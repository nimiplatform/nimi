import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, ChevronDown, Copy, RefreshCw, X } from 'lucide-react';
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
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = copyStatus === 'copied';

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopyStatus('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function managerHint() {
    if (!entry) return t('Settings.connections.managerUnavailable');
    if (entry.localOnly) return t('Settings.connections.localPreviewHint');
    if (!primaryQuery.isSuccess) return t('Settings.connections.managerStatusUnknown');
    const primary = primaryQuery.data;
    if (!primary?.bindingId) return t('Settings.connections.unboundHint');
    if (!primary.thisRuntime) {
      return t('Settings.connections.otherPrimaryHint', {
        otherPrimaryName: primary.displayName || t('Settings.connections.anotherPC'),
      });
    }
    if (!remoteQuery.isSuccess || remoteQuery.data.bindingId !== primary.bindingId) {
      return t('Settings.connections.managerStatusUnknown');
    }
    return remoteQuery.data.enabled
      ? t('Settings.connections.approvedManagerHint')
      : t('Settings.connections.enableManagerHint');
  }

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
    if (!entry) return;
    try {
      await bindings.app.commands.writeClipboardText(entry.url);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  }

  const refreshing = primaryQuery.isFetching || remoteQuery.isFetching;
  async function refreshAll() {
    await Promise.all([primaryQuery.refetch(), remoteQuery.refetch()]);
  }

  return (
    <div className="flex min-w-0 max-w-full items-center gap-2">
      <Popover
        open={popoverOpen}
        onOpenChange={(nextOpen) => {
          setPopoverOpen(nextOpen);
          if (nextOpen) {
            setCopyStatus('idle');
            setFailed(false);
          }
        }}
      >
        {entry ? (
          <PopoverAnchor asChild>
            <div className="inline-flex min-w-0 items-stretch">
              <Button
                tone="secondary"
                size="sm"
                disabled={opening}
                onClick={() => void openManager()}
                className="min-w-0 shrink gap-1.5 rounded-r-none pr-2.5 focus-visible:z-10"
                trailingIcon={<ArrowUpRight size={14} aria-hidden="true" />}
              >
                {opening
                  ? t('Settings.connections.opening')
                  : entry.localOnly
                    ? t('Settings.connections.previewWebManager')
                    : t('Settings.connections.webManager')}
              </Button>
              <PopoverTrigger asChild>
                <IconButton
                  tone="secondary"
                  size="sm"
                  aria-label={t('Settings.connections.managerDetails')}
                  className="-ml-px rounded-l-none text-[var(--nimi-text-secondary)]"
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
            <Button tone="secondary" size="sm" trailingIcon={<ChevronDown size={13} aria-hidden="true" />}>
              {t('Settings.connections.webManager')}
            </Button>
          </PopoverTrigger>
        )}

        <PopoverContent
          aria-label={t('Settings.connections.webManager')}
          align="end"
          side="bottom"
          sideOffset={10}
          className="w-[336px] max-w-[calc(100vw-1.5rem)]"
        >
          <div className="space-y-3.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <NimiText as="h3" role="label" className="text-sm">
                    {t('Settings.connections.webManager')}
                  </NimiText>
                  {entry && !entry.localOnly ? (
                    <span className="text-xs font-medium text-[var(--nimi-action-primary-bg)]">
                      {t('Settings.connections.remoteWebEntry')}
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
                {managerHint()}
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
                      {copied ? t('Settings.connections.copied') : t('Settings.connections.copy')}
                    </Button>
                  </div>
                  <div className="font-mono text-xs leading-relaxed break-all select-all text-[var(--nimi-text-secondary)]">
                    {entry.url}
                  </div>
                  {copyStatus === 'failed' && (
                    <p role="alert" className="text-xs text-[var(--nimi-status-danger-soft-text)]">
                      {t('Settings.connections.copyFailed')}
                    </p>
                  )}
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
      <PageShell headingAs="h1" title={t('Navigation.connections')} status={<ConnectionsHeaderActions />}>
        <HomePrimaryRuntime />
      </PageShell>
    </DesktopUnifiedStageLayout>
  );
}
