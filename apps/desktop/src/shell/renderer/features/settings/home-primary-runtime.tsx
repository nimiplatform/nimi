import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineAlert, NimiText, TextField } from '@nimiplatform/kit/ui';
import { AlertTriangle, ArrowUpRight, Clock } from 'lucide-react';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { useAppStore } from '../../app-shell/providers/app-store.js';
import { openExternalUrl } from '../../bridge/runtime-bridge.js';
import { InlineFeedback } from '../../ui/feedback/inline-feedback.js';
import { useHomePrimaryRuntimeQuery } from './home-remote-access-query.js';
import { HomeRemoteAccess } from './home-remote-access.js';

export function HomePrimaryRuntime() {
  const user = useAppStore((state) => state.auth.user);
  const account = String(user?.id || '');
  const realm = String(user?.realmEnvironmentId || '');
  return <OwnedPrimaryRuntime key={`${realm}:${account}`} account={account} realm={realm} />;
}

// @nimi-authority: rule.nimi.runtime.remote-access.primary-host-control
function OwnedPrimaryRuntime({
  account,
  realm,
}: {
  account: string;
  realm: string;
}) {
  const sdk = useDesktopRendererSdk();
  const { t, i18n } = useTranslation();
  const [name, setName] = useState('My PC');
  const [busy, setBusy] = useState(false);
  const [showReplaceForm, setShowReplaceForm] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; message: string; technicalDetail?: string } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const state = useHomePrimaryRuntimeQuery();
  const { refetch } = state;
  const awaitingConfirmation = feedback?.kind === 'info' && !state.data?.thisRuntime;
  useEffect(() => {
    if (!awaitingConfirmation) return;
    const refreshOnReturn = () => { void refetch(); };
    window.addEventListener('focus', refreshOnReturn);
    return () => window.removeEventListener('focus', refreshOnReturn);
  }, [awaitingConfirmation, refetch]);
  const primaryStateKnown = state.isSuccess;
  const isThisRuntime = primaryStateKnown && Boolean(state.data?.thisRuntime);
  const hasOtherBinding = primaryStateKnown && Boolean(state.data?.bindingId && !state.data?.thisRuntime);
  const showSetupForm =
    primaryStateKnown &&
    Boolean(state.data && !state.data.thisRuntime) &&
    (!hasOtherBinding || showReplaceForm);

  async function prepare() {
    if (busy || !state.data || !name.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const intent = await sdk.accountProduct().primaryRuntime.preparePrimaryRuntime({
        action: state.data.bindingId ? 'reinitialize' : 'bind',
        expectedBindingId: state.data.bindingId,
        displayName: name.trim(),
      });
      if (!mounted.current) return;
      const opened = await openExternalUrl(intent.confirmationUrl);
      if (!opened.opened) throw new Error('browser unavailable');
      if (mounted.current) setFeedback({ kind: 'info', message: t('Settings.primaryPc.waiting') });
    } catch (reason) {
      const code = extractNimiErrorFields(reason).reasonCode;
      if (code === 'REALM_CONFLICT' && mounted.current) {
        const current = await refetch();
        if (!mounted.current) return;
        if (current.isSuccess) {
          setShowReplaceForm(false);
          setFeedback(current.data.bindingId ? null : { kind: 'error', message: t('Settings.primaryPc.conflict'), technicalDetail: code });
          return;
        }
      }
      if (mounted.current) {
        setFeedback({
          kind: 'error',
          message: t('Settings.primaryPc.failed'),
          technicalDetail: code || undefined,
        });
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const primaryAction =
    hasOtherBinding && !showSetupForm ? (
      <Button tone="primary" disabled={busy} onClick={() => setShowReplaceForm(true)}>
        {t('Settings.primaryPc.switchHere')}
      </Button>
    ) : null;

  const validAfterNotice =
    primaryStateKnown && state.data?.validAfter && Date.parse(state.data.validAfter) > Date.now() ? (
      <InlineAlert tone="info" icon={<Clock size={15} aria-hidden="true" />}>
        {t('Settings.primaryPc.activationTime')}
        <time dateTime={state.data.validAfter} className="font-medium tabular-nums">
          {new Date(state.data.validAfter).toLocaleString(i18n.language)}
        </time>
      </InlineAlert>
    ) : null;

  const setupDrawer =
    showSetupForm && state.data ? (
      <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] pt-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <NimiText as="label" htmlFor="primary-runtime-name" role="caption" className="block text-[var(--nimi-text-secondary)]">
              {t('Settings.primaryPc.name')}
            </NimiText>
            <TextField
              id="primary-runtime-name"
              value={name}
              maxLength={80}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              tone="primary"
              className="min-h-[var(--nimi-sizing-field-md-height)]"
              trailingIcon={<ArrowUpRight size={14} aria-hidden="true" />}
              disabled={busy || !name.trim()}
              onClick={() => void prepare()}
            >
              {busy ? t('Settings.primaryPc.opening') : state.data.bindingId ? t('Settings.primaryPc.replace') : t('Settings.primaryPc.bind')}
            </Button>
            {hasOtherBinding ? (
              <Button
                tone="ghost"
                className="min-h-[var(--nimi-sizing-field-md-height)]"
                disabled={busy}
                onClick={() => {
                  setShowReplaceForm(false);
                  setFeedback(null);
                }}
              >
                {t('Settings.primaryPc.cancel')}
              </Button>
            ) : null}
          </div>
        </div>

        {state.data.bindingId ? (
          <p className="flex items-start gap-2 text-xs leading-relaxed text-[var(--nimi-status-warning-soft-text)]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              {t('Settings.primaryPc.warning')} {t('Settings.primaryPc.activationDelay')}
            </span>
          </p>
        ) : (
          <NimiText role="helper" className="text-xs">
            {t('Settings.primaryPc.bindHint')}
          </NimiText>
        )}

        {feedback ? <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} /> : null}
      </div>
    ) : feedback && !state.data?.thisRuntime ? (
      <div className="border-t border-[var(--nimi-border-subtle)] pt-4">
        <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />
      </div>
    ) : null;

  const primaryDrawer =
    validAfterNotice || setupDrawer ? (
      <>
        {validAfterNotice}
        {setupDrawer}
      </>
    ) : null;

  return (
    <HomeRemoteAccess
      account={account}
      realm={realm}
      primaryBindingId={primaryStateKnown ? state.data?.bindingId || '' : ''}
      primaryDisplayName={primaryStateKnown ? state.data?.displayName || '' : ''}
      hasOtherBinding={hasOtherBinding}
      primarySetupOpen={showSetupForm}
      primaryAction={primaryAction}
      primaryDrawer={primaryDrawer}
      primaryError={state.isError ? t('Settings.primaryPc.failed') : undefined}
      validAfter={state.data?.validAfter ?? ''}
      primaryStatus={state.status}
      thisRuntime={isThisRuntime}
    />
  );
}
