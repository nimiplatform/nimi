import { useContext, useEffect, useRef, useState, type ReactElement } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, InlineAlert, NimiText, Toggle } from '@nimiplatform/kit/ui';
import { Radio } from 'lucide-react';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { useAppStore, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useOptionalDesktopRendererBindings } from '../../renderer/binding-context.js';
import { InlineFeedback } from '../../ui/feedback/inline-feedback.js';
import { useHomeRemoteAccessQuery } from '../settings/home-remote-access-query.js';
import { selectorsEqual } from '../settings/home-remote-wake-subscriber.js';

export interface AppsRemoteWakeSectionProps {
  readonly appId: string;
  readonly launchSelector: Uint8Array;
}

export function AppsRemoteWakeSection({
  appId,
  launchSelector,
}: AppsRemoteWakeSectionProps): ReactElement | null {
  const bindings = useOptionalDesktopRendererBindings();
  const queryClient = useContext(QueryClientContext);
  if (!bindings || !queryClient || launchSelector.length === 0) {
    return null;
  }
  return (
    <ConnectedAppsRemoteWakeSection
      appId={appId}
      launchSelector={launchSelector}
    />
  );
}

function ConnectedAppsRemoteWakeSection({
  appId,
  launchSelector,
}: AppsRemoteWakeSectionProps): ReactElement {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  const bindings = useOptionalDesktopRendererBindings();
  const queryClient = useContext(QueryClientContext);
  const auth = useAppStore((state) => state.auth);
  const account = String(auth.user?.id ?? '');
  const realm = String(auth.user?.realmEnvironmentId ?? '');
  const query = useHomeRemoteAccessQuery();

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly kind: 'info' | 'error';
    readonly message: string;
    readonly technicalDetail?: string;
  } | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const bindingId = query.data?.bindingId?.trim() || '';
  const policy = (query.data?.wakePolicies ?? []).find((item) =>
    selectorsEqual(item.launchSelector, launchSelector),
  );
  // Per-installation remote wake is strictly opt-in (default OFF when absent).
  const allowRemoteWake = Boolean(policy?.allowRemoteWake);
  const signedIn = auth.status === 'authenticated' && Boolean(account && realm);
  const toggleDisabled = busy || !signedIn || query.isPending || query.isError || !bindingId;

  const statusText = busy
    ? t('Apps.remoteWake.statusSaving')
    : query.isError
      ? t('Apps.remoteWake.statusUnavailable')
      : query.isPending && signedIn
        ? t('Apps.remoteWake.statusLoading')
        : allowRemoteWake
          ? t('Apps.remoteWake.statusOn')
          : t('Apps.remoteWake.statusOff');

  async function handleToggle(nextAllowed: boolean): Promise<void> {
    if (submitting.current || !bindingId || !bindings) return;
    submitting.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const api = bindings.sdk.accountProduct().remoteAccess;
      const result = await api.setInstalledAppRemoteWakePolicy({
        launchSelector: launchSelector.slice(),
        allowRemoteWake: nextAllowed,
        expectedBindingId: bindingId,
      });
      if (!mounted.current) return;
      if (result.state && queryClient) {
        queryClient.setQueryData(
          ['home-remote-access', realm, account, auth.authorizationRevision],
          result.state,
        );
      }
      if (result.auditDiagnostic) {
        setFeedback({ kind: 'info', message: t('Apps.remoteWake.auditIncomplete') });
      }
      await query.refetch();
    } catch (reason) {
      if (mounted.current) {
        setFeedback({
          kind: 'error',
          message: t('Apps.remoteWake.saveError'),
          technicalDetail: extractNimiErrorFields(reason).reasonCode || undefined,
        });
      }
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section data-testid="apps-remote-wake-section">
      <h2 className="desktop-module-section-title">{t('Apps.remoteWake.title')}</h2>
      <p className="mt-1 text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
        {t('Apps.remoteWake.description')}
      </p>

      <div className="mt-4 space-y-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] text-[var(--nimi-action-primary-bg)]">
              <Radio className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <NimiText as="h3" role="label" className="text-sm text-[color:var(--nimi-text-primary)]">
                  {t('Apps.remoteWake.toggleLabel')}
                </NimiText>
                <span className="text-xs font-medium text-[color:var(--nimi-text-muted)]">
                  {statusText}
                </span>
              </div>
              <p className="text-xs leading-5 text-[color:var(--nimi-text-secondary)]">
                {t('Apps.remoteWake.toggleHint')}
              </p>
            </div>
          </div>

          <Toggle
            checked={allowRemoteWake}
            disabled={toggleDisabled}
            ariaLabel={t('Apps.remoteWake.toggleLabel')}
            onValueChange={(nextAllowed) => {
              void handleToggle(nextAllowed);
            }}
          />
        </div>

        {query.isError ? (
          <div className="space-y-2 border-t border-[var(--nimi-border-subtle)] pt-3">
            <InlineFeedback
              feedback={{
                kind: 'error',
                message: t('Apps.remoteWake.loadError'),
                technicalDetail: extractNimiErrorFields(query.error).reasonCode || undefined,
              }}
            />
            <Button tone="secondary" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
              {t('Common.retry')}
            </Button>
          </div>
        ) : null}

        {signedIn && !query.isPending && !query.isError && !bindingId ? (
          <InlineAlert
            tone="info"
            action={(
              <Button
                tone="secondary"
                size="sm"
                onClick={() => {
                  void navigation.push({ id: 'connections', connectionAppId: appId });
                }}
              >
                {t('Apps.remoteWake.openConnections')}
              </Button>
            )}
          >
            {t('Apps.remoteWake.bindPrimaryRequired')}
          </InlineAlert>
        ) : null}

        {signedIn && !query.isPending && !query.isError && bindingId && !query.data?.enabled ? (
          <InlineAlert
            tone="info"
            action={(
              <Button
                tone="secondary"
                size="sm"
                onClick={() => {
                  void navigation.push({ id: 'connections', connectionAppId: appId });
                }}
              >
                {t('Apps.remoteWake.openConnections')}
              </Button>
            )}
          >
            {t('Apps.remoteWake.remoteAccessOffNote')}
          </InlineAlert>
        ) : null}

        {feedback ? (
          <div className="border-t border-[var(--nimi-border-subtle)] pt-3">
            <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
