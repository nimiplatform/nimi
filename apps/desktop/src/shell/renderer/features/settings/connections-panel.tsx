import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, ChevronDown, Copy, Globe2, RefreshCw, X } from 'lucide-react';
import { Button, IconButton, NimiText, Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@nimiplatform/kit/ui';
import { DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { PageShell } from './settings-layout-components.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { InlineFeedback } from '../../ui/feedback/inline-feedback.js';
import { HomePrimaryRuntime } from './home-primary-runtime.js';
import { useHomePrimaryRuntimeQuery, useHomeRemoteAccessQuery } from './home-remote-access-query.js';

function ConnectionsHeaderActions() {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const entry = bindings.app.projection.runtimeManagerEntry();
  const primaryQuery = useHomePrimaryRuntimeQuery();
  const remoteQuery = useHomeRemoteAccessQuery();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isThisRuntime = primaryQuery.isSuccess && Boolean(primaryQuery.data?.thisRuntime);
  const otherPrimaryName =
    primaryQuery.isSuccess && primaryQuery.data?.bindingId && !primaryQuery.data?.thisRuntime
      ? primaryQuery.data.displayName || (t('Settings.connections.anotherPC'))
      : '';
  const isUnbound = primaryQuery.isSuccess && !primaryQuery.data?.bindingId;
  const remoteEnabled = Boolean(
    isThisRuntime &&
      primaryQuery.data?.bindingId &&
      remoteQuery.data?.bindingId === primaryQuery.data.bindingId &&
      remoteQuery.data?.enabled,
  );

  const webHelperText = !entry
    ? t('Settings.connections.managerUnavailable')
    : entry.localOnly
      ? t('Settings.connections.localPreviewHint')
      : otherPrimaryName
        ? t('Settings.connections.otherPrimaryHint', { otherPrimaryName })
        : isUnbound
          ? t('Settings.connections.unboundHint')
          : remoteEnabled
            ? t('Settings.connections.approvedManagerHint')
            : t('Settings.connections.enableManagerHint');

  async function openManager() {
    if (!entry || opening) return;
    setOpening(true);
    setFailed(false);
    try {
      await bindings.app.commands.openAccountManagement('runtime');
      setPopoverOpen(false);
    } catch {
      setFailed(true);
      setPopoverOpen(true);
    } finally {
      setOpening(false);
    }
  }

  async function copyEntryUrl() {
    if (!entry?.url) return;
    try {
      await navigator.clipboard?.writeText(entry.url);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  const refreshing = primaryQuery.isFetching || remoteQuery.isFetching;
  async function refreshAll() {
    await Promise.all([primaryQuery.refetch(), remoteQuery.refetch()]);
  }

  return (
    <div className="flex items-center gap-2">
      <Popover
        open={popoverOpen}
        onOpenChange={(nextOpen) => {
          setPopoverOpen(nextOpen);
          if (nextOpen) {
            setCopied(false);
          }
        }}
      >
        {entry ? (
          <PopoverAnchor asChild>
            <div className="inline-flex items-stretch overflow-hidden rounded-[var(--nimi-radius-action)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]">
              <Button
                tone="ghost"
                size="sm"
                disabled={opening}
                onClick={() => void openManager()}
                className="rounded-none border-0 pr-2.5 pl-3"
                leadingIcon={(
                  <Globe2
                    size={14}
                    className={entry.localOnly ? 'text-[var(--nimi-status-warning)]' : 'text-[var(--nimi-action-primary-bg)]'}
                    aria-hidden="true"
                  />
                )}
                trailingIcon={<ArrowUpRight size={13} className="text-[var(--nimi-text-muted)]" aria-hidden="true" />}
              >
                <span>{opening ? (t('Settings.connections.opening')) : t('Settings.connections.webManager')}</span>
                {entry.localOnly ? (
                  <span className="rounded-full bg-[var(--nimi-status-warning-soft-bg)] px-1.5 py-0.5 text-[0.6875rem] font-medium leading-none text-[var(--nimi-status-warning-soft-text)]">
                    {t('Settings.connections.devPreview')}
                  </span>
                ) : null}
              </Button>
              <PopoverTrigger asChild>
                <IconButton
                  tone="ghost"
                  size="sm"
                  aria-label={t('Settings.connections.managerDetails')}
                  className="rounded-none border-l border-[var(--nimi-border-subtle)] px-2 text-[var(--nimi-text-secondary)]"
                  icon={(
                    <ChevronDown
                      size={13}
                      className={`transition-transform duration-150 ${popoverOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  )}
                />
              </PopoverTrigger>
            </div>
          </PopoverAnchor>
        ) : (
          <PopoverTrigger asChild>
            <Button
              tone="secondary"
              size="sm"
              leadingIcon={<Globe2 size={14} className="text-[var(--nimi-text-muted)]" aria-hidden="true" />}
            >
              {t('Settings.connections.webManager')}
            </Button>
          </PopoverTrigger>
        )}

        <PopoverContent
          align="end"
          side="bottom"
          sideOffset={10}
          className="w-[336px] space-y-3.5 rounded-[var(--nimi-radius-md)] border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-overlay)] p-4 shadow-[var(--nimi-elevation-floating)]"
        >
          <div role="dialog" aria-label={t('Settings.connections.webManager')} className="space-y-3.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <NimiText as="h3" role="label" className="text-sm">
                    {t('Settings.connections.webManager')}
                  </NimiText>
                  {entry ? (
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        entry.localOnly ? 'text-[var(--nimi-status-warning-soft-text)]' : 'text-[var(--nimi-action-primary-bg)]'
                      }`}
                    >
                      <span
                        className={`size-1.5 rounded-full ${
                          entry.localOnly ? 'bg-[var(--nimi-status-warning)]' : 'bg-[var(--nimi-action-primary-bg)]'
                        }`}
                        aria-hidden="true"
                      />
                      {entry.localOnly
                        ? t('Settings.connections.localOnlyDevPreview')
                        : t('Settings.connections.remoteWebEntry')}
                    </span>
                  ) : null}
                </div>
                <IconButton
                  tone="ghost"
                  size="sm"
                  onClick={() => setPopoverOpen(false)}
                  aria-label={t('Settings.connections.close')}
                  icon={<X size={13} aria-hidden="true" />}
                />
              </div>
              <NimiText role="helper" className="leading-relaxed">
                {webHelperText}
              </NimiText>
            </div>

            {entry ? (
              <>
                <div className="space-y-1 rounded-[var(--nimi-radius-md)] bg-[var(--nimi-surface-panel)] px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--nimi-text-muted)]">
                      {t('Settings.connections.entryAddress')}
                    </span>
                    <Button
                      tone="ghost"
                      size="sm"
                      onClick={() => void copyEntryUrl()}
                      className="min-h-6 px-2 text-xs"
                      leadingIcon={copied ? (
                        <Check size={12} className="text-[var(--nimi-status-success)]" aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                    >
                      {copied ? (t('Settings.connections.copied')) : t('Settings.connections.copy')}
                    </Button>
                  </div>
                  <div className="font-mono text-xs leading-relaxed break-all select-all text-[var(--nimi-text-secondary)]">
                    {entry.url}
                  </div>
                </div>

                <Button
                  tone="primary"
                  className="w-full justify-center"
                  loading={opening}
                  trailingIcon={<ArrowUpRight size={14} aria-hidden="true" />}
                  onClick={() => void openManager()}
                >
                  {opening
                    ? t('Settings.connections.opening')
                    : entry.localOnly
                      ? t('Settings.connections.openLocalPreview')
                      : t('Settings.connections.openInBrowser')}
                </Button>
              </>
            ) : null}

            {failed ? (
              <InlineFeedback
                feedback={{
                  kind: 'error',
                  message: t('Settings.connections.managerOpenFailed'),
                }}
                onDismiss={() => setFailed(false)}
              />
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      <IconButton
        tone="secondary"
        size="sm"
        disabled={refreshing}
        onClick={() => void refreshAll()}
        title={t('Settings.connections.refreshStatus')}
        aria-label={t('Settings.connections.refreshStatus')}
        icon={(
          <RefreshCw
            size={15}
            className={refreshing ? 'animate-spin motion-reduce:animate-none text-[var(--nimi-action-primary-bg)]' : ''}
            aria-hidden="true"
          />
        )}
      />
    </div>
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.connections
export function ConnectionsPanel() {
  const { t } = useTranslation();

  return (
    <DesktopUnifiedStageLayout data-testid="panel:connections">
      <PageShell
        headingAs="h1"
        title={t('Navigation.connections')}
        description={
          t('Settings.connections.description')
        }
        status={<ConnectionsHeaderActions />}
        contentClassName="gap-5"
      >
        <HomePrimaryRuntime />
      </PageShell>
    </DesktopUnifiedStageLayout>
  );
}
