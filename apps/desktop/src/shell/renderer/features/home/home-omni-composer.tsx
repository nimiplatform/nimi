import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { RouteAndSubmitOutcome, type RouteAndSubmitInputResponse } from '@nimiplatform/sdk/runtime/generated';
import { openShellFileDialog } from '@nimiplatform/kit/shell/renderer/bridge';
import {
  HomePartnerPanel,
  type HomeDesktopActions,
  type HomeWorkOverview,
  type HomeWorkRequest,
  type OmniHumanContact,
  type HomePartnerClient,
} from '@nimiplatform/home-shell-ui/partner';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { useAppStoreApi } from '../../app-shell/providers/app-store.js';
import { captureHomeNavigationScope } from '../../app-shell/providers/home-navigation.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { resolvePartnerForHandle } from '../agents/partner-directory-model.js';
import { toChatUserFacingRuntimeError } from '../chat/chat-runtime-error-message.js';
import { useHomeOmniMemory } from './home-omni-memory.js';
import type { HomeOmniRouteStatus } from './home-omni-composer-model.js';

export type HomeOmniComposerProps = Readonly<{
  accountKey: string | null;
  ownerUserId: string;
  partnerClient: HomePartnerClient | null;
  humanContacts?: readonly OmniHumanContact[];
  work: HomeWorkOverview | null;
  workRequest?: HomeWorkRequest | null;
  onRequestHandled?: () => void;
  cloudRouteStatus: HomeOmniRouteStatus;
  cloudModelLabel?: string | null;
  onOpenHumanChatDraft: (contactId: string, draftText: string) => void;
  onPartnerEstablished: () => void;
  onOpenPartnerChat: (localAgentRef: string, draftText?: string) => void | Promise<void>;
  onOpenWorkReceiver: (workSessionRef: string) => void;
  onOpenModelSwitch: () => void;
  onOpenAllPartners?: () => void;
  onExplorePartners?: () => void;
}>;

function ModelControl({ cloudRouteStatus: status, cloudModelLabel, onOpenModelSwitch }: Pick<HomeOmniComposerProps,
  'cloudRouteStatus' | 'cloudModelLabel' | 'onOpenModelSwitch'>) {
  const { t } = useTranslation();
  const model = cloudModelLabel || t(status === 'cloud' ? 'runtimeConfig.systemEntry.cloud' : 'runtimeConfig.overview.omni.externalExecutorFallback');
  const notices = {
    cloud: t('runtimeConfig.overview.omni.cloudDataDestinationNotice', { model }),
    'external-lan': t('runtimeConfig.overview.omni.externalLanDataDestinationNotice', { model }),
    'external-cloud': t('runtimeConfig.overview.omni.externalCloudDataDestinationNotice', { model }),
    'external-same-host': t('runtimeConfig.overview.omni.externalSameHostDataDestinationNotice', { model }),
    local: t('runtimeConfig.overview.omni.localDataDestinationNotice'),
    'local-setup': t('runtimeConfig.overview.omni.localTextSetup'),
    'local-preparing': t('runtimeConfig.overview.omni.localTextPreparing'),
    loading: t('runtimeConfig.overview.omni.cloudDataDestinationLoading'),
    unknown: t('runtimeConfig.overview.omni.cloudDataDestinationUnknown'),
  };
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2 text-xs text-[var(--nimi-text-secondary)]"
      data-testid="home-omni-cloud-notice" data-route-status={status}>
      <span>{notices[status]}</span>
      <button type="button" className="font-semibold underline" onClick={onOpenModelSwitch}>
        {t('runtimeConfig.overview.omni.configureModel')}
      </button>
    </div>
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r015
// @nimi-authority: rule.nimi.desktop.product-surfaces.home-omni-composer
export function HomeOmniComposer(props: HomeOmniComposerProps) {
  const { t, i18n } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const store = useAppStoreApi();
  const memory = useHomeOmniMemory();
  const { accountKey, ownerUserId, partnerClient, work, workRequest, onRequestHandled } = props;

  // Desktop alone can also resume authorized private App sessions. Ask Runtime
  // for this one kind before pagination, separately from personal PC work.
  const searchAppWork = useCallback<HomeDesktopActions['searchAppWork']>(async (query, signal) => {
    const { items } = await sdk.accountProduct().sessions.listSessions({
      agentHandle: '', includeArchived: true, searchQuery: query, sessionKinds: ['app_work'],
      statusFilter: '', pageSize: 8, pageToken: '',
    }, { signal });
    return items.filter(item => item.status !== 'deleting' && item.status !== 'deleted')
      .map(({ workSessionRef, title, archivedAt, agentBinding }) => ({
        workSessionRef, title: title || workSessionRef, archived: Boolean(archivedAt), agentBinding,
      }));
  }, [sdk]);

  const desktop: HomeDesktopActions = {
    humanContacts: props.humanContacts ?? [],
    openHumanDraft: props.onOpenHumanChatDraft,
    established: props.onPartnerEstablished,
    managePartners: props.onOpenAllPartners,
    explorePartners: props.onExplorePartners,
    openReceiver: props.onOpenWorkReceiver,
    async openChat(partner, text) {
      const account = captureAccountActionScope(store);
      if (!account) return;
      const position = captureHomeNavigationScope(store.navigation);
      try {
        const native = await resolvePartnerForHandle(sdk, ownerUserId, partner.agentHandle);
        if (account.isCurrent() && position.isCurrent()) await props.onOpenPartnerChat(native.partner.localAgentRef, text);
      } finally { position.dispose(); account.dispose(); }
    },
    async chooseWorkspace() {
      const result = await openShellFileDialog({
        kind: 'directory', title: t('runtimeConfig.overview.omni.menuAuthorizeWorkspace'),
      });
      return result.canceled ? null : result.paths[0] ?? null;
    },
    searchAppWork,
    async appendAppWork(task, text, requestId) {
      const unconfirmed = t('runtimeConfig.overview.omni.routeUnconfirmed');
      const account = captureAccountActionScope(store);
      if (!account) throw Object.assign(new Error(unconfirmed), { isOutcomeUncertain: false });
      let response: RouteAndSubmitInputResponse;
      try {
        response = await sdk.accountProduct().sessions.routeAndSubmitInput({
          agentHandle: task.agentBinding, requestId, text, explicitWorkSessionRef: task.workSessionRef,
          entrySurface: 'home_omni', workspaceRoot: '', workspaceWritable: false, attachmentPaths: [],
          workArtifactIds: [], cardSourceSessionRef: '', cardSourceMaxSeq: '0', cardSourceTurnRefs: [], handoffBriefText: '',
          replyToMessageRef: '', delegationObjectId: '', selectedCandidateRef: '', trustTierHint: 'trusted',
        }, { signal: account.signal });
        account.signal.throwIfAborted();
      } catch (reason) {
        const failure = toChatUserFacingRuntimeError(reason, unconfirmed, t);
        throw Object.assign(new Error(failure.message), {
          isOutcomeUncertain: failure.isOutcomeUncertain ?? (failure.canManualRetry !== false && failure.code !== 'AGENT_BUSY'),
        });
      } finally { account.dispose(); }
      const queued = response.outcome === RouteAndSubmitOutcome.DEFERRED_BODY_OFFLINE;
      if (response.resolvedWorkSessionRef !== task.workSessionRef || (!queued && response.outcome !== RouteAndSubmitOutcome.ACCEPTED)) {
        throw Object.assign(new Error(unconfirmed), { isOutcomeUncertain: true });
      }
      emitFeedbackToast({
        kind: 'info',
        message: t(queued ? 'runtimeConfig.overview.omni.appTaskQueued' : 'runtimeConfig.overview.omni.appTaskSubmitted'),
      });
    },
    modelControl: <ModelControl {...props} />,
  };

  return (
    <HomePartnerPanel key={memory.scopeKey} client={partnerClient} scopeKey={accountKey ?? ''}
      locale={(i18n.resolvedLanguage || i18n.language).startsWith('zh') ? 'zh' : 'en'}
      connecting={false} onConnect={() => emitFeedbackToast({
        kind: 'error', message: t(accountKey ? 'runtimeConfig.overview.attention.runtimeUnavailable' : 'runtimeConfig.partners.signIn'),
      })}
      desktop={desktop} memory={memory} work={work}
      workRequest={workRequest ?? memory.request}
      onRequestHandled={workRequest ? onRequestHandled : () => { memory.request = null; }} />
  );
}
