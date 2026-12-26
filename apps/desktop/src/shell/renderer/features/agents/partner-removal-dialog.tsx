import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, InlineAlert } from '@nimiplatform/kit/ui';
import { extractNimiRuntimeReasonCodeFromError } from '@nimiplatform/sdk/runtime';
import { useAppStoreApi, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { captureHomeNavigationScope } from '../../app-shell/providers/home-navigation.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { refreshPartnerInventory } from './partner-directory-model.js';

const P = 'runtimeConfig.partners.remove';

// @nimi-authority: rule.nimi.desktop.product-surfaces.partner-removal
export function PartnerRemovalDialog({ accountId, scopeKey, localAgentRef, name, onClose }: {
  accountId: string;
  scopeKey: string;
  localAgentRef: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const store = useAppStoreApi();
  const navigation = useHomeNavigation();
  const client = useQueryClient();
  const inFlight = useRef(false);
  const [state, setState] = useState<'ready' | 'pending' | 'failed' | 'memoryUnavailable'>('ready');

  const remove = async () => {
    if (inFlight.current) return;
    const account = captureAccountActionScope(store);
    if (!account || account.accountId !== accountId || navigation.getSnapshot().current.destination.partner?.localAgentRef !== localAgentRef) {
      account?.dispose();
      setState('failed');
      return;
    }
    const position = captureHomeNavigationScope(navigation);
    inFlight.current = true;
    setState('pending');
    try {
      const response = await sdk.withRuntimeProtectedScopes(['runtime.agent.admin'], options =>
        sdk.accountProduct().agents.terminateAgent({ agentId: localAgentRef, reason: 'partner-removed' }, options));
      if (!account.isCurrent()) return;
      if (!response.ack?.ok) {
        void refreshPartnerInventory(client, accountId);
        if (position.isCurrent()) setState('failed');
        return;
      }
      client.removeQueries({ queryKey: ['home-partner', accountId, scopeKey, localAgentRef], exact: true });
      client.removeQueries({ queryKey: ['home-partner-reference', accountId, scopeKey, localAgentRef], exact: true });
      void refreshPartnerInventory(client, accountId);
      if (!position.isCurrent()) return;
      onClose();
      emitFeedbackToast({ kind: 'success', message: t(`${P}.success`, { name }) });
      void navigation.replace({ id: 'contacts', contactView: 'partners' });
    } catch (error) {
      if (!account.isCurrent()) return;
      void refreshPartnerInventory(client, accountId);
      if (position.isCurrent()) {
        setState(extractNimiRuntimeReasonCodeFromError(error) === 'AI_LOCAL_SERVICE_UNAVAILABLE'
          ? 'memoryUnavailable' : 'failed');
      }
    } finally {
      inFlight.current = false;
      position.dispose();
      account.dispose();
    }
  };

  return <ConfirmDialog
    open
    title={t(`${P}.title`, { name })}
    message={<div className="space-y-3">
      <p className="font-medium text-[var(--nimi-text-primary)]">{t(`${P}.warning`)}</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>{t(`${P}.conversations`)}</li>
        <li>{t(`${P}.settings`)}</li>
        <li>{t(`${P}.activity`)}</li>
      </ul>
      <p>{t(`${P}.retained`)}</p>
      {state === 'failed' || state === 'memoryUnavailable' ? <InlineAlert tone="danger">{t(`${P}.${state}`)}</InlineAlert> : null}
    </div>}
    confirmLabel={t(`${P}.confirm`)}
    cancelLabel={t('Common.cancel')}
    pendingLabel={t(`${P}.pending`)}
    loading={state === 'pending'}
    onConfirm={() => { void remove(); }}
    onClose={onClose}
  />;
}
