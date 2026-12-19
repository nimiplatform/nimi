import { ZhiyuCharacterDiscovery, type ZhiyuCharacterCache } from '../discovery/ZhiyuCharacterDiscovery.js';
import { useZhiyuTransportConnected } from '../../production/transport-context.js';
import type { ZhiyuConversationOpenRequest } from './conversation-open.js';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import { getNimiShell, waitForNimiShell, type NimiShellElement, type NimiShellEvents } from '@nimiplatform/app-shell';
import type { AgentCenterNavigation } from '@nimiplatform/kit/features/agent-center';
import { useNimiNavigationSnapshot } from '@nimiplatform/kit/ui/app-chrome';
import { ConfirmDialog } from '@nimiplatform/kit/ui';
import { useZhiyuNavigationOwner, type ZhiyuDestination } from './navigation.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocalAppConversationQuote } from '@nimiplatform/kit/features/chat/runtime';
import { createInitialZhiyuEvidence, type ZhiyuEvidence } from './evidence';
import { useAgentComposerPersistence, agentSubmissionRejection, isUncertainAgentSubmissionError, reconcileAgentSubmission, AgentSubmissionSaveError, isLocalAppConversationAccessDenied, type AgentPendingSubmission } from '@nimiplatform/kit/features/chat/headless';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { turnStatusFromChat } from './app-evidence-transitions';
import { zhiyuRuntimeChatApplyIdentity, type ZhiyuRuntimeChatApplyIdentity } from './chat-turn-apply-guard';
import { ZhiyuAgentChatSurface } from '../agent-chat/ZhiyuAgentChatSurface';
import { agentConfigurationErrorMessage } from '../agent-chat/agent-configuration-error';
import type { ZhiyuRuntimeAgentChatAttachment, ZhiyuConversationSubmitIntent } from '../agent-chat/agent-conversation-state';
import { projectZhiyuHomeProductState } from './home-product-state';
import { projectZhiyuAvatarLaunchAction } from '../avatar/avatar-launch';
import { ZhiyuDisplayDialog } from '../avatar/ZhiyuDisplayDialog';
import type { ZhiyuAvatarLaunchFeedback } from '../avatar/avatar-launch-feedback';
import type { DisplayPrompt, ZhiyuAvatarLaunchResult } from '../avatar/avatar-launch-handoff';
import type { ZhiyuCanonicalRendererBindings } from '../../renderer/contract';
import type { NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { sameZhiyuRuntimeAgentInventory } from '../agent/agent-inventory-projection';
import { projectZhiyuAuthorizedAgentCenterHandle } from '../agent/agent-center-handle';
import {
  isZhiyuDirectLocalAppSubmitEnabled,
} from './direct-local-app-submit-gate';
import { createZhiyuCanonicalAgentCenterSession } from '../../renderer/agent-center-session';
import { ZhiyuResourcePackPresentationController } from '../../resource-pack/presentation-controller';
import type { ZhiyuResourcePackPlacementAck } from '../../production/resource-pack-placement-bridge';
import { isZhiyuResourcePackPlacementReady } from '../../production/resource-pack-placement-readiness';

type PendingResourcePackPlacement = Readonly<{
  placementKey: string;
  conversationAnchorId: string;
  agentHandle: NimiLocalAppAgentHandle;
}>;

type AvatarSwitchConfirmation = Readonly<{
  scope: string;
  bindings: ZhiyuCanonicalRendererBindings;
  isCurrent: () => boolean;
  prompt: DisplayPrompt;
  resolve: (receiverRef: string | null) => void;
}>;

const subscribeNoop = () => () => undefined;
const readNoAgentCenterSnapshot = () => null;

export function ZhiyuCanonicalApp(props: { readonly bindings: ZhiyuCanonicalRendererBindings }) {
  const { bindings } = props;
  const transportConnected = useZhiyuTransportConnected();
  const [evidence, setEvidence] = useState<ZhiyuEvidence>(() => createInitialZhiyuEvidence());
  const owner = useZhiyuNavigationOwner();
  const { navigation, viewKey, runtimeSignal } = owner;
  const snapshot = useNimiNavigationSnapshot<ZhiyuDestination>();
  const destination = snapshot.current.destination;
  const selectedAgentHandle = destination.agentHandle ?? null;
  const characterCache = useMemo<ZhiyuCharacterCache>(() => new Map(), [bindings, viewKey, evidence.auth.ready]);
  const characterInventoryKey = JSON.stringify(evidence.inventory.localAgents.map(agent => agent.agentHandle).sort());
  const draftByPartner = useRef(new Map<string, string>());
  const draftRef = useRef('');
  const previousPosition = useRef<ZhiyuDestination | null>(null);
  const draftKey = destination.agentHandle ?? 'unselected';
  const [selectedLocalAgentRefreshKey, setSelectedLocalAgentRefreshKey] = useState(0);
  const [draft, setDraft] = useState('');
  const [pendingOpen, setPendingOpen] = useState<(ZhiyuConversationOpenRequest & { agentHandle: NimiLocalAppAgentHandle; draftHandled: boolean; entryKey: string; navigationGeneration: number }) | null>(null);
  const [draftOffer, setDraftOffer] = useState<{ text: string; anchor: string } | null>(null);
  const openGeneration = useRef(0);
  const lastOpenId = useRef('');

  const [pendingResourcePackPlacement, setPendingResourcePackPlacement] = useState<PendingResourcePackPlacement | null>(null);
  const observationRef = useRef<ReturnType<typeof bindings.app.events.subscribeConversation> | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submissionBusy = useRef<string | null>(null);
  const scopeKey = JSON.stringify([viewKey, selectedAgentHandle, evidence.conversation.conversationAnchorId]);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const isCurrentScope = (key: string) => runtimeSignal !== null && !runtimeSignal.aborted && currentScope.current === key;
  const [deniedScope, setDeniedScope] = useState<string | null>(null);
  const accessDenied = deniedScope === scopeKey;
  const markAccessDenied = useCallback((error: unknown) => {
    if (!isLocalAppConversationAccessDenied(error)) return;
    setDeniedScope(scopeKey);
    setEvidence(current => ({ ...current, chat: createInitialZhiyuEvidence().chat }));
    observationRef.current?.invalidateAccess(error);
  }, [scopeKey]);
  useEffect(() => { setSubmitting(false); setSubmissionError(null); }, [scopeKey]);
  const avatarScope = JSON.stringify([viewKey, selectedAgentHandle,
    destination.conversationAnchorId, evidence.conversation.agentHandle, evidence.conversation.conversationAnchorId]);
  const currentAvatarScope = useRef({ key: avatarScope, bindings });
  currentAvatarScope.current = { key: avatarScope, bindings };
  const avatarAttempt = useRef<{ controller: AbortController } | null>(null);
  const avatarSwitchConfirmationRef = useRef<AvatarSwitchConfirmation | null>(null);
  const [avatarSwitchConfirmation, setAvatarSwitchConfirmation] = useState<AvatarSwitchConfirmation | null>(null);
  const [avatarFeedback, setAvatarFeedback] = useState<{
    scope: string; bindings: ZhiyuCanonicalRendererBindings; value: ZhiyuAvatarLaunchFeedback;
  } | null>(null);
  useLayoutEffect(() => {
    setAvatarFeedback(null);
    setAvatarSwitchConfirmation(null);
    return () => {
      avatarAttempt.current?.controller.abort();
      avatarAttempt.current = null;
      const confirmation = avatarSwitchConfirmationRef.current;
      avatarSwitchConfirmationRef.current = null;
      confirmation?.resolve(null);
    };
  }, [avatarScope, bindings]);
  const visibleAvatarFeedback = avatarFeedback?.scope === avatarScope && avatarFeedback.bindings === bindings
    ? avatarFeedback.value : null;
  // A successful handoff confirms a point in time. The receiving App owns subsequent visibility.
  // Keep visible-awaiting-release notices persistent while automatic playback remains muted.
  useEffect(() => {
    if (visibleAvatarFeedback?.state !== 'settled') return;
    const { result } = visibleAvatarFeedback;
    if (result.reasonCode === 'zhiyu-display-visible-awaiting-release') return;
    if (result.state !== 'opened' && result.reasonCode !== 'zhiyu-display-cancelled') return;
    const dismiss = window.setTimeout(() => setAvatarFeedback(null), 5000);
    return () => window.clearTimeout(dismiss);
  }, [visibleAvatarFeedback]);
  const visibleAvatarSwitchConfirmation = avatarSwitchConfirmation?.scope === avatarScope
    && avatarSwitchConfirmation.bindings === bindings;
  const targetName = evidence.inventory.localAgents.find(a => a.agentHandle === evidence.conversation.agentHandle)?.displayName;
  const composerDraft = useMemo(() => {
    let text = draftByPartner.current.get(draftKey) ?? '';
    let revision = 0;
    const listeners = new Set<() => void>();
    return { get current() { return text; }, set current(value: string) { if (text !== value) { text = value; revision++; listeners.forEach(listener => listener()); } },
      get revision() { return revision; }, subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  }, [selectedAgentHandle]);
  const conversation = useCallback(() => bindings.app.commands.conversation(), [bindings]);
  const quote = useLocalAppConversationQuote({
    scopeKey: `${viewKey}|${evidence.conversation.conversationAnchorId || selectedAgentHandle || ''}`,
    agentHandle: evidence.auth.ready ? evidence.conversation.agentHandle : null,
    conversationAnchorId: evidence.conversation.conversationAnchorId,
    conversation,
    accessDenied,
    onAccessDenied: markAccessDenied,
    onError: error => logRendererEvent({ level: 'warn', area: 'zhiyu-chat', message: 'quotation-failed', details: extractNimiErrorFields(error) }),
  });
  const draftClient = useCallback(() => bindings.app.commands.draftClient(), [bindings, transportConnected]);
  const persistence = useAgentComposerPersistence({ scopeKey, agentHandle: evidence.conversation.agentHandle ?? '',
    client: draftClient, draft: composerDraft, subscribe: composerDraft.subscribe,
    quoteDraft: quote.draftRef, subscribeQuote: quote.subscribe,
    isCurrent: () => transportConnected && isCurrentScope(scopeKey) && evidence.conversation.ready,
    onRestored: () => setDraft(composerDraft.current),
  });
  useEffect(() => {
    const subscribe = bindings.app.events.subscribeConversationOpen;
    const resolve = bindings.app.projection.resolveConversationOpen;
    if (!subscribe || !resolve || !evidence.auth.ready || !evidence.inventory.ready) return;
    let active = true;
    let stopWatchingOrigin: (() => void) | undefined;
    const unsubscribe = subscribe(request => {
      if (!request) { stopWatchingOrigin?.(); openGeneration.current++; setPendingOpen(null); return; }
      if (lastOpenId.current === request.requestId) return;
      lastOpenId.current = request.requestId;
      stopWatchingOrigin?.();
      const generation = ++openGeneration.current;
      const origin = navigation.getSnapshot();
      let departed = false;
      const stopOrigin = navigation.subscribe(() => {
        const current = navigation.getSnapshot();
        if (current.generation !== origin.generation || current.current.key !== origin.current.key) departed = true;
      });
      stopWatchingOrigin = stopOrigin;
      const isCurrent = () => active && !departed && generation === openGeneration.current;
      setPendingOpen(null);
      void resolve(request, isCurrent).then(async target => {
        if (!isCurrent()) throw new Error('Conversation opening superseded.');
        stopOrigin();
        const result = await navigation.push({ id: 'partner', ...target });
        if (!active || generation !== openGeneration.current || !['committed', 'unchanged'].includes(result.status)) throw new Error('Conversation opening superseded.');
        const reached = navigation.getSnapshot();
        setPendingOpen({ ...request, agentHandle: target.agentHandle, draftHandled: false, entryKey: reached.current.key, navigationGeneration: reached.generation });
      }).catch(() => { if (active) bindings.app.commands.acknowledgeConversationOpen?.({ requestId: request.requestId, status: 'failed' }); }).finally(stopOrigin);
    });
    return () => { active = false; stopWatchingOrigin?.(); openGeneration.current++; unsubscribe(); };
  }, [bindings, navigation, evidence.auth.ready, viewKey, evidence.inventory.ready]);
  useEffect(() => {
    if (!pendingOpen) return;
    const cancelOnDeparture = () => {
      const current = navigation.getSnapshot();
      if (current.current.key === pendingOpen.entryKey && current.generation === pendingOpen.navigationGeneration) return;
      openGeneration.current++;
      bindings.app.commands.acknowledgeConversationOpen?.({ requestId: pendingOpen.requestId, status: 'failed' });
      setPendingOpen(null);
    };
    const unsubscribe = navigation.subscribe(cancelOnDeparture);
    cancelOnDeparture();
    return unsubscribe;
  }, [pendingOpen, navigation, bindings]);
  useEffect(() => {
    if (!pendingOpen || pendingOpen.draftHandled || !evidence.conversation.ready
      || evidence.conversation.agentHandle !== pendingOpen.agentHandle || evidence.conversation.conversationAnchorId !== pendingOpen.conversationAnchorId
      || persistence.status !== 'saved') return;
    const text = pendingOpen.text ?? '';
    if (text && text !== composerDraft.current) {
      if (composerDraft.current || quote.draftRef.current || persistence.submission) setDraftOffer({ text, anchor: pendingOpen.conversationAnchorId });
      else { composerDraft.current = text; setDraft(text); }
    }
    setPendingOpen(current => current?.requestId === pendingOpen.requestId ? { ...current, draftHandled: true } : current);
  }, [pendingOpen, evidence.conversation, persistence.status, persistence.submission, composerDraft, quote.draftRef]);
  useEffect(() => {
    if (draftOffer && draftOffer.anchor !== destination.conversationAnchorId) setDraftOffer(null);
  }, [destination.conversationAnchorId, draftOffer]);
  const finishConversationOpen = useCallback(() => {
    if (!pendingOpen || !pendingOpen.draftHandled || persistence.status !== 'saved') return;
    bindings.app.commands.acknowledgeConversationOpen?.({ requestId: pendingOpen.requestId, status: 'opened' });
    setPendingOpen(null);
  }, [pendingOpen, persistence.status, bindings]);
  draftRef.current = draft;
  useLayoutEffect(() => {
    const previous = previousPosition.current;
    const previousKey = previous?.agentHandle ?? 'unselected';
    if (previous) draftByPartner.current.set(previousKey, draftRef.current);
    const samePartner = previous && (previous.conversationAnchorId && previous.conversationAnchorId === destination.conversationAnchorId || previous.agentHandle && previous.agentHandle === destination.agentHandle);
    const restoredDraft = samePartner ? draftRef.current : draftByPartner.current.get(draftKey) ?? '';
    composerDraft.current = restoredDraft;
    setDraft(restoredDraft);
    previousPosition.current = destination;
  }, [draftKey]);
  useLayoutEffect(() => {
    setEvidence(current => ({ ...createInitialZhiyuEvidence(), runtime: current.runtime, auth: current.auth, inventory: current.inventory }));
  }, [selectedAgentHandle]);
  useEffect(() => { owner.setHasSidebar(evidence.auth.ready); }, [evidence.auth.ready, owner.setHasSidebar]);
  const resourcePackPlacementGenerationRef = useRef(0);
  const latestAgentInventoryRef = useRef<ZhiyuEvidence['inventory']>(evidence.inventory);
  const renderEvidence = evidence;
  const agentCenterHandle = projectZhiyuAuthorizedAgentCenterHandle(renderEvidence);
  const agentCenterConversationAnchorId = renderEvidence.conversation.ready
    && renderEvidence.conversation.agentHandle === agentCenterHandle
    ? renderEvidence.conversation.conversationAnchorId
    : null;
  const resourcePackController = useMemo(
    () => new ZhiyuResourcePackPresentationController(),
    [agentCenterConversationAnchorId, agentCenterHandle],
  );
  const resourcePackPresentation = useSyncExternalStore(
    resourcePackController.subscribe,
    resourcePackController.getSnapshot,
    resourcePackController.getSnapshot,
  );
  const agentCenterBinding = useMemo(
    () => bindings.app.projection.agentCenterBinding(agentCenterHandle),
    [bindings, agentCenterHandle],
  );
  const agentCenterSession = useMemo(
    () => createZhiyuCanonicalAgentCenterSession(
      agentCenterHandle,
      agentCenterConversationAnchorId,
      agentCenterBinding,
      resourcePackController,
    ),
    [agentCenterBinding, agentCenterConversationAnchorId, agentCenterHandle, resourcePackController],
  );
  const agentCenterNavigationRef = useRef<AgentCenterNavigation | null>(null);
  // The Conversation owns the only live Pack preview and Manager Session.
  // Let Center navigate here without loading a second React root.
  const openAgentCenterHandlerRef = useRef<(event: NimiShellEvents['nimi:open-agent-center']) => void>(() => undefined);
  openAgentCenterHandlerRef.current = (event) => {
    event.preventDefault();
    const shell = getNimiShell();
    if (!runtimeSignal || runtimeSignal.aborted || !shell?.scope?.features.agentManagement) return;
    const handle = event.detail.agentHandle;
    if (handle && handle !== agentCenterHandle) {
      if (!evidence.inventory.localAgents.some(agent => agent.agentHandle === handle)) {
        setSubmissionError('这位伙伴当前不可用，请重新选择。');
        return;
      }
      handleSelectLocalAgent(handle, 'overview');
      return;
    }
    const current = navigation.getSnapshot().current.destination;
    if (current.id === 'partner' && current.panel) {
      queueMicrotask(() => {
        const panel = typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('[data-zhiyu-region="agent-panel"]')
          : null;
        panel?.focus({ preventScroll: true });
      });
      return;
    }
    void navigation.push({
      id: 'partner',
      ...(current.agentHandle ? { agentHandle: current.agentHandle } : {}),
      ...(current.conversationAnchorId ? { conversationAnchorId: current.conversationAnchorId } : {}),
      panel: 'overview',
    });
  };
  useEffect(() => {
    if (!runtimeSignal) return undefined;
    let active = true;
    let attachedShell: NimiShellElement | null = null;
    const controller = new AbortController();
    const forward = (event: NimiShellEvents['nimi:open-agent-center']) => {
      openAgentCenterHandlerRef.current(event);
    };
    const detach = () => {
      attachedShell?.removeEventListener('nimi:open-agent-center', forward);
      attachedShell?.removeAttribute('handle-section');
      attachedShell = null;
    };
    const attach = (shell: NimiShellElement) => {
      if (!active || attachedShell === shell) return;
      detach();
      attachedShell = shell;
      // Partner requests open in place, so the side handle keeps account and connection controls reachable.
      shell.setAttribute('handle-section', 'account');
      shell.addEventListener('nimi:open-agent-center', forward);
    };
    const existing = getNimiShell();
    if (existing) {
      attach(existing);
    } else {
      void waitForNimiShell({ signal: AbortSignal.any([runtimeSignal, controller.signal]) }).then(attach, () => undefined);
    }
    return () => {
      active = false;
      controller.abort();
      detach();
    };
  }, [runtimeSignal]);

  const agentCenterSessionRef = useRef(agentCenterSession);
  const agentCenterSnapshot = useSyncExternalStore(
    agentCenterSession?.subscribe ?? subscribeNoop,
    agentCenterSession?.getSnapshot ?? readNoAgentCenterSnapshot,
    readNoAgentCenterSnapshot,
  );
  const latestConversationIdentityRef = useRef<ZhiyuRuntimeChatApplyIdentity>(
    zhiyuRuntimeChatApplyIdentity(evidence.conversation),
  );

  useEffect(() => () => {
    agentCenterSession?.dispose();
  }, [agentCenterSession]);

  useEffect(() => {
    agentCenterSessionRef.current = agentCenterSession;
  }, [agentCenterSession]);

  useEffect(() => () => resourcePackController.dispose(), [resourcePackController]);

  useEffect(() => {
    const subscribe = bindings.app.events.subscribeResourcePackPlacement;
    const resolveTarget = bindings.app.projection.resolveResourcePackPlacementTarget;
    const acknowledge = bindings.app.commands.acknowledgeResourcePackPlacement;
    if (!subscribe || !resolveTarget || !acknowledge) return undefined;
    let active = true;
    const unsubscribe = subscribe((request) => {
      const generation = ++resourcePackPlacementGenerationRef.current;
      const placementKey = `resource-pack-placement-${generation}`;
      setPendingResourcePackPlacement(null);
      void resolveTarget({
        agentHandle: request.agentHandle,
        isCurrent: () => active && resourcePackPlacementGenerationRef.current === generation,
      }).then((target) => {
        if (!active || resourcePackPlacementGenerationRef.current !== generation) return;
        const latest = latestConversationIdentityRef.current;
        const targetChanged = latest.agentHandle !== target.agentHandle
          || latest.conversationAnchorId !== target.conversationAnchorId;
        if (targetChanged) {
          agentCenterSessionRef.current?.invalidate();
          agentCenterSessionRef.current?.dispose();
          void navigation.push({ id: 'partner', agentHandle: target.agentHandle as NimiLocalAppAgentHandle, conversationAnchorId: target.conversationAnchorId, panel: 'appearance' });
          setSelectedLocalAgentRefreshKey((current) => current + 1);
          setEvidence((current) => {
            const initial = createInitialZhiyuEvidence();
            return {
              ...initial,
              runtime: current.runtime,
              auth: current.auth,
              inventory: current.inventory,
            };
          });
        }
        setPendingResourcePackPlacement(Object.freeze({
          placementKey,
          conversationAnchorId: target.conversationAnchorId,
          agentHandle: target.agentHandle as NimiLocalAppAgentHandle,
        }));
      }).catch((error) => {
        if (!active || resourcePackPlacementGenerationRef.current !== generation) return;
        sendResourcePackPlacementAck(acknowledge, {
          status: 'failed',
          reasonCode: resourcePackPlacementFailureReason(error),
        });
      });
    });
    return () => {
      active = false;
      resourcePackPlacementGenerationRef.current += 1;
      unsubscribe();
    };
  }, [bindings, navigation]);

  useEffect(() => {
    const pending = pendingResourcePackPlacement;
    const acknowledge = bindings.app.commands.acknowledgeResourcePackPlacement;
    if (!pending || !acknowledge) return undefined;
    const timer = window.setTimeout(() => {
      sendResourcePackPlacementAck(acknowledge, {
        status: 'failed',
        reasonCode: 'destination-session-failed',
      });
      setPendingResourcePackPlacement((current) => current?.placementKey === pending.placementKey ? null : current);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [bindings, pendingResourcePackPlacement]);

  useEffect(() => {
    latestAgentInventoryRef.current = renderEvidence.inventory;
    bindings.app.events.onProjectionChanged?.(renderEvidence);
    latestConversationIdentityRef.current = zhiyuRuntimeChatApplyIdentity(renderEvidence.conversation);
  }, [bindings, renderEvidence]);

  useEffect(() => {
    if (!transportConnected) return;
    let active = true;
    const entry = navigation.getSnapshot();
    const isCurrent = () => active && navigation.getSnapshot().generation === entry.generation && navigation.getSnapshot().current.key === entry.current.key;
    void (async () => {
      const home = await bindings.app.projection.loadHome({
        selectedAgentHandle,
        previousConversationAnchorId: destination.conversationAnchorId ?? null,
        isCurrent,
      });
      if (!isCurrent()) {
        return;
      }
      if (home.localAgent.ready && home.localAgent.agentHandle) {
        const anchor = home.conversation.ready ? home.conversation.conversationAnchorId : destination.conversationAnchorId;
        // Only Runtime proves a default/rotated opaque handle and Conversation anchor.
        if (home.localAgent.agentHandle !== selectedAgentHandle || anchor !== destination.conversationAnchorId) {
          void navigation.replace({ ...destination, agentHandle: home.localAgent.agentHandle, ...(anchor ? { conversationAnchorId: anchor } : {}) });
        }
      }
      setEvidence((current) => {
        const turn = bindings.app.projection.projectTurnReadiness(home.conversation, home.inventory);
        return {
          ...current,
          ...home,
          turn,
        };
      });
    })();
    return () => {
      active = false;
    };
  }, [transportConnected, bindings, navigation, selectedAgentHandle, destination.conversationAnchorId, snapshot.current.key, snapshot.generation, selectedLocalAgentRefreshKey]);

  useEffect(() => {
    if (!transportConnected) return undefined;
    let active = true;
    let inFlight = false;
    const refreshAgentInventory = async () => {
      if (!active || !runtimeSignal || runtimeSignal.aborted || inFlight) return;
      inFlight = true;
      try {
        const inventory = await bindings.app.projection.loadAgentInventory();
        if (!active || runtimeSignal.aborted || sameZhiyuRuntimeAgentInventory(latestAgentInventoryRef.current, inventory)) return;
        latestAgentInventoryRef.current = inventory;
        setEvidence((current) => ({ ...current, inventory }));
        setSelectedLocalAgentRefreshKey((current) => current + 1);
      } finally {
        inFlight = false;
      }
    };
    const handleWindowFocus = () => {
      void refreshAgentInventory();
      void agentCenterSession?.refresh();
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [transportConnected, runtimeSignal, agentCenterSession, bindings]);

  useEffect(() => {
    const agentHandle = renderEvidence.conversation.agentHandle;
    const conversationAnchorId = renderEvidence.conversation.conversationAnchorId;
    if (!transportConnected || !renderEvidence.conversation.ready || !agentHandle || !conversationAnchorId) {
      return undefined;
    }
    const observation = bindings.app.events.subscribeConversation({
      agentHandle, conversationAnchorId,
      onChat: chat => setEvidence(current => current.conversation.agentHandle !== agentHandle || current.conversation.conversationAnchorId !== conversationAnchorId
        ? current : { ...current, chat, turn: turnStatusFromChat(chat) }),
      onStatus: (status, error) => {
        setConnectionStatus(status);
        if (status === 'ready') setDeniedScope(current => current === currentScope.current ? null : current);
        else if (status === 'error') markAccessDenied(error);
      },
    });
    observationRef.current = observation;
    return () => { observation.close(); if (observationRef.current === observation) observationRef.current = null; };
  }, [transportConnected, bindings, renderEvidence.conversation.ready, renderEvidence.conversation.agentHandle, renderEvidence.conversation.conversationAnchorId, markAccessDenied]);

  const product = useMemo(() => projectZhiyuHomeProductState(renderEvidence), [renderEvidence]);
  const avatarLaunchAction = useMemo(() => projectZhiyuAvatarLaunchAction(renderEvidence), [renderEvidence]);
  useEffect(() => {
    if (!pendingResourcePackPlacement
      || !renderEvidence.conversation.ready
      || renderEvidence.conversation.agentHandle !== pendingResourcePackPlacement.agentHandle
      || renderEvidence.conversation.conversationAnchorId !== pendingResourcePackPlacement.conversationAnchorId
      || !agentCenterSession) {
      return;
    }
    void agentCenterSession.refresh();
  }, [
    agentCenterSession,
    pendingResourcePackPlacement,
    renderEvidence.conversation.agentHandle,
    renderEvidence.conversation.conversationAnchorId,
    renderEvidence.conversation.ready,
  ]);
  const readyResourcePackPlacementKey = pendingResourcePackPlacement
    && renderEvidence.conversation.ready
    && renderEvidence.conversation.agentHandle === pendingResourcePackPlacement.agentHandle
    && renderEvidence.conversation.conversationAnchorId === pendingResourcePackPlacement.conversationAnchorId
    && agentCenterSession
    && isZhiyuResourcePackPlacementReady(agentCenterSnapshot)
    ? pendingResourcePackPlacement.placementKey
    : null;

  const submitEnabled = transportConnected && connectionStatus === 'ready' && !submitting && !persistence.submission && isZhiyuDirectLocalAppSubmitEnabled({ evidence: renderEvidence, draft });
  const composerState = evidence.chat.textTurnId || submitting ? 'submitting' : submitEnabled ? 'ready' : 'blocked';

  async function submitPending(submission: AgentPendingSubmission, clearedRevision: number | undefined) {
    if (!transportConnected || submissionBusy.current === currentScope.current) return;
    const scope = currentScope.current;
    const agentHandle = evidence.conversation.agentHandle;
    if (!agentHandle || submission.conversationAnchorId !== evidence.conversation.conversationAnchorId) return;
    submissionBusy.current = scope;
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const admitted = await reconcileAgentSubmission({ conversation: bindings.app.commands.conversation(), agentHandle, submission,
        sendIfMissing: true, isCurrent: () => isCurrentScope(scope) });
      if (admitted && isCurrentScope(scope)) await persistence.acknowledge(submission.requestId);
    } catch (error) {
      if (!isCurrentScope(scope)) return;
      markAccessDenied(error);
      const rejection = agentSubmissionRejection(error);
      if (rejection === 'AGENT_BUSY') {
        // An attachment can finish decoding after the user starts a new draft.
        if (clearedRevision === composerDraft.revision) {
          setDraft(submission.text);
          composerDraft.current = submission.text;
        }
        await persistence.acknowledge(submission.requestId, { keepQuote: true });
        throw new Error('伙伴正在处理另一条消息，输入已保留，请稍后再发送。', { cause: error });
      } else {
        const directCode = error && typeof error === 'object' && 'reasonCode' in error && typeof error.reasonCode === 'string'
          ? error.reasonCode : undefined;
        const causeCode = error instanceof Error && error.cause && typeof error.cause === 'object' && 'reasonCode' in error.cause
          ? error.cause.reasonCode : undefined;
        const structuredCode = directCode && (!(error instanceof Error && error.cause !== undefined) || causeCode === directCode)
          ? directCode : undefined;
        const uncertain = isUncertainAgentSubmissionError(error);
        const configCode = rejection === 'AI_CONFIG_NOT_FOUND' ? rejection : (!uncertain ? structuredCode : undefined);
        const configurationError = agentConfigurationErrorMessage(configCode);
        setSubmissionError(configurationError
          ? `${configurationError}原消息已保留，完成设置后可继续发送。`
          : '暂未确认消息是否已受理。原内容已保留，可按原请求继续查回或发送。');
      }
    } finally {
      if (submissionBusy.current === scope) submissionBusy.current = null;
      if (scope === currentScope.current) setSubmitting(false);
    }
  }

  // @nimi-authority: rule.nimi.runtime.conversation-message-interaction.quote-input
  function captureSubmitIntent(text: string): ZhiyuConversationSubmitIntent {
    if (!isCurrentScope(scopeKey) || accessDenied || !evidence.conversation.agentHandle || !evidence.conversation.conversationAnchorId) {
      throw new Error('当前会话已变化，请检查输入后重试。');
    }
    if (quote.state.status !== 'empty' && quote.state.status !== 'ready') {
      throw new Error('请等待引用准备完成，或取消引用后再发送。');
    }
    return Object.freeze({ scopeKey, agentHandle: evidence.conversation.agentHandle, conversationAnchorId: evidence.conversation.conversationAnchorId,
      text, textRevision: composerDraft.revision, quoteRevision: quote.draftRef.revision,
      quote: quote.state.input ? Object.freeze({ ...quote.state.input }) : null });
  }

  async function handleSubmit(
    textInput: string,
    attachment?: ZhiyuRuntimeAgentChatAttachment,
    retryOfTurnId?: string,
    captured?: ZhiyuConversationSubmitIntent,
    options?: { readonly signal?: AbortSignal; readonly preserveDraft?: boolean },
  ) {
    if (options?.signal?.aborted) return;
    if (!transportConnected) throw new Error('主电脑暂时未连接，草稿已保留，恢复连接后可继续发送。');
    const intent = retryOfTurnId ? null : captured ?? captureSubmitIntent(textInput);
    if (intent && !isCurrentScope(intent.scopeKey)) throw new Error('当前会话已变化，原输入未发送。');
    const quoteInput = intent?.quote ?? null;
    const quoteRevision = intent?.quoteRevision ?? quote.draftRef.revision;
    const textRevision = intent?.textRevision ?? composerDraft.revision;
    if (submissionBusy.current === currentScope.current || (!retryOfTurnId && persistence.submission)) return;
    const agentHandle = intent?.agentHandle ?? evidence.conversation.agentHandle;
    const conversationAnchorId = intent?.conversationAnchorId ?? evidence.conversation.conversationAnchorId;
    if (!agentHandle || !conversationAnchorId) return;
    const scope = intent?.scopeKey ?? currentScope.current;
    const text = (intent?.text ?? textInput).trim();
    if (!text && !attachment && !retryOfTurnId) return;
    setSubmissionError(null);
    setSubmitting(true);
    submissionBusy.current = scope;
    let prepared = false;
    try {
      const requestId = await bindings.app.commands.allocateTurnRequestId();
      if (!isCurrentScope(scope) || options?.signal?.aborted) return;
      const uploaded = attachment ? await bindings.app.commands.conversation().uploadAttachment({ agentHandle, conversationAnchorId, ...attachment }) : null;
      if (!isCurrentScope(scope) || options?.signal?.aborted) return;
      const submission: AgentPendingSubmission = { requestId, conversationAnchorId, text, artifactIds: uploaded ? [uploaded.artifactId] : [], ...(quoteInput ? { quote: quoteInput } : {}), ...(retryOfTurnId ? { retryOfTurnId } : {}) };
      const revision = textRevision;
      await persistence.prepare(submission, {
        quoteRevision,
        textRevision,
        preserveDraft: Boolean(options?.preserveDraft),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      if (options?.signal?.aborted) {
        await persistence.acknowledge(submission.requestId, { keepQuote: true }).catch(() => {});
        return;
      }
      if (!isCurrentScope(scope)) return;
      prepared = true;
      let clearedRevision: number | undefined;
      if (!retryOfTurnId && !options?.preserveDraft && composerDraft.revision === revision) {
        composerDraft.current = '';
        clearedRevision = composerDraft.revision;
        setDraft('');
      }
      if (submissionBusy.current === scope) submissionBusy.current = null;
      await submitPending(submission, clearedRevision);
    } catch (error) {
      if (!isCurrentScope(scope)) return;
      // A definite admission rejection must reach Composer unchanged so its
      // text and attachment remain available for the next explicit attempt.
      if (prepared) throw error;
      logRendererEvent({ level: 'warn', area: 'zhiyu-chat', message: 'submission-preparation-failed', details: { ...extractNimiErrorFields(error instanceof Error ? error.cause ?? error : error), detail: error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined } });
      throw new Error(error instanceof AgentSubmissionSaveError ? '消息尚未发送：暂时无法保存。输入仍在，请稍后重试。' : '消息尚未发送，原输入已保留，请重试。', { cause: error }); // Keep the composer attachment when upload/save never reached admission.
    } finally {
      if (submissionBusy.current === scope) submissionBusy.current = null;
      if (scope === currentScope.current) setSubmitting(false);
    }
  }

  async function handleStopChat() {
    if (!transportConnected) return;
    const agentHandle = evidence.conversation.agentHandle;
    const conversationAnchorId = evidence.conversation.conversationAnchorId;
    const expectedTurnId = evidence.chat.textTurnId;
    const scope = currentScope.current;
    if (!agentHandle || !conversationAnchorId || !expectedTurnId) return;
    try {
      await bindings.app.commands.conversation().interruptTurn({ agentHandle, conversationAnchorId, expectedTurnId });
    } catch {
      if (scope === currentScope.current) setSubmissionError('尚未确认停止结果，正在重新读取。已收到的内容会保留。');
    } finally { if (scope === currentScope.current) await observationRef.current?.refresh(); }
  }

  function handleSelectLocalAgent(agentHandle: NimiLocalAppAgentHandle, panel?: import('@nimiplatform/kit/features/agent-center').AgentCenterSectionId) {
    const commit = () => {
      agentCenterSession?.invalidate();
      agentCenterSession?.dispose();
      const initial = createInitialZhiyuEvidence();
      void navigation.push({ id: 'partner', agentHandle, ...(panel ? { panel } : {}) });
      setSelectedLocalAgentRefreshKey((current) => current + 1);
      setEvidence((current) => ({
        ...initial,
        runtime: current.runtime,
        auth: current.auth,
        inventory: current.inventory,
      }));
    };
    if (agentCenterNavigationRef.current) {
      agentCenterNavigationRef.current.requestLeave(commit);
    } else {
      commit();
    }
  }

  function handleRetryAgentCenter() {
    setSelectedLocalAgentRefreshKey((current) => current + 1);
  }

  function settleAvatarSwitchConfirmation(receiverRef: string | null) {
    const confirmation = avatarSwitchConfirmation;
    if (!confirmation || confirmation !== avatarSwitchConfirmationRef.current) return;
    avatarSwitchConfirmationRef.current = null;
    setAvatarSwitchConfirmation(null);
    confirmation.resolve(confirmation.isCurrent() ? receiverRef : null);
  }

  // @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r012
  async function handleAvatarLaunch() {
    if (avatarAttempt.current) return;
    const isScopeCurrent = () => {
      const current = navigation.getSnapshot().current.destination;
      return runtimeSignal !== null && !runtimeSignal.aborted && currentAvatarScope.current.key === avatarScope && currentAvatarScope.current.bindings === bindings
        && current.agentHandle === destination.agentHandle
        && current.conversationAnchorId === destination.conversationAnchorId;
    };
    if (!isScopeCurrent()) return;
    const launch = bindings.app.commands.launchAvatar;
    if (!launch || avatarLaunchAction.state !== 'ready') return;
    const attempt = { controller: new AbortController() };
    avatarAttempt.current = attempt;
    setAvatarFeedback({ scope: avatarScope, bindings, value: { state: 'pending' } });
    let result: ZhiyuAvatarLaunchResult;
    try {
      const isCurrent = () => avatarAttempt.current === attempt && isScopeCurrent();
      result = await launch({
        evidence: renderEvidence, isCurrent, signal: attempt.controller.signal,
        prompt: prompt => {
          if (!isCurrent() || avatarSwitchConfirmationRef.current) return Promise.resolve(null);
          return new Promise<string | null>(resolve => {
            const confirmation = { scope: avatarScope, bindings, isCurrent, resolve, prompt };
            avatarSwitchConfirmationRef.current = confirmation;
            setAvatarSwitchConfirmation(confirmation);
          });
        },
      });
    } catch (error) {
      const fields = extractNimiErrorFields(error);
      result = { state: 'blocked', reasonCode: fields.reasonCode || 'zhiyu-display-failed',
        actionHint: fields.actionHint || 'check_display_app',
        message: error instanceof Error ? error.message : '未能确认伙伴形象。' };
    }
    if (avatarAttempt.current !== attempt || !isScopeCurrent()) return;
    avatarAttempt.current = null;
    setAvatarFeedback({ scope: avatarScope, bindings, value: { state: 'settled', result } });
  }

  return (
    <>
    <ConfirmDialog
      open={Boolean(draftOffer)}
      title="保留当前草稿，还是追加新文字？"
      message={<><p>收到一份带入的草稿，当前草稿保持不变。</p><p className="mt-3 whitespace-pre-wrap break-words">{draftOffer?.text}</p></>}
      confirmLabel="追加到当前草稿"
      cancelLabel="保留当前草稿"
      confirmTone="primary"
      onConfirm={() => {
        if (!draftOffer) return;
        const text = composerDraft.current ? composerDraft.current + '\n\n' + draftOffer.text : draftOffer.text;
        composerDraft.current = text; setDraft(text); setDraftOffer(null);
      }}
      onClose={() => setDraftOffer(null)}
    />
    <ZhiyuAgentChatSurface
      onDiscover={() => void navigation.push({ id: 'discover', agentHandle: destination.agentHandle, conversationAnchorId: destination.conversationAnchorId, query: '' })}
      discovery={destination.id === 'discover' ? <ZhiyuCharacterDiscovery key={JSON.stringify(destination.sourceRef) ?? 'catalog'} client={bindings.app.commands.characters()} cache={characterCache} inventoryKey={characterInventoryKey} query={destination.query ?? ''} selectedKey={destination.sourceKey} sourceRef={destination.sourceRef}
        onSearch={query => void navigation.replace({ ...destination, query, sourceKey: undefined, sourceRef: undefined })}
        onSelect={sourceKey => void navigation.push({ ...destination, sourceKey, sourceRef: undefined })}
        onPartner={partner => handleSelectLocalAgent(partner.agentHandle)}
        onBack={() => void navigation.push({ id: 'partner', agentHandle: destination.agentHandle, conversationAnchorId: destination.conversationAnchorId })}
        openWorld={bindings.app.commands.openDesktopWorld} /> : undefined}
      onOpenHomePartner={bindings.app.commands.openDesktopPartner && evidence.conversation.ready ? () => {
        void bindings.app.commands.openDesktopPartner!(evidence.conversation.conversationAnchorId!).catch(error => setSubmissionError(error instanceof Error ? error.message : String(error)));
      } : undefined}
      openRequest={pendingOpen?.draftHandled && evidence.conversation.conversationAnchorId === pendingOpen.conversationAnchorId ? pendingOpen : null}
      onOpenRequestReady={finishConversationOpen}
      evidence={renderEvidence}
      product={product}
      draft={draft}
      submitEnabled={submitEnabled}
      submitting={submitting}
      composerState={composerState}
      draftSaveStatus={persistence.status}
      onRetryDraftSave={persistence.retry}
      interactionNotice={submissionError}
      connectionStatus={connectionStatus}
      pendingSubmission={persistence.submission}
      onAcknowledgeSubmission={async requestId => {
        await persistence.acknowledge(requestId);
        if (currentScope.current === scopeKey) setSubmissionError(null);
      }}
      onRestoreSubmission={text => {
        if (currentScope.current !== scopeKey || !text) return;
        const previous = composerDraft.current;
        const restored = previous && previous !== text ? `${previous}\n\n${text}` : text;
        composerDraft.current = restored;
        draftByPartner.current.set(draftKey, restored);
        setDraft(restored);
      }}
      onRefreshConversation={() => { void observationRef.current?.refresh(); }}
      onReloadImages={() => { observationRef.current?.retryMedia(); }}
      onRegenerate={() => {
        if (!evidence.chat.regenerateTurnId) return;
        void handleSubmit('', undefined, evidence.chat.regenerateTurnId).catch(error => {
          if (currentScope.current === scopeKey) setSubmissionError(error instanceof Error ? error.message : '暂时无法重新回答，请稍后重试。');
        });
      }}
      conversation={conversation}
      quote={quote}
      accessDenied={accessDenied}
      onInteractionError={markAccessDenied}
      avatarLaunchAction={avatarLaunchAction}
      avatarLaunchFeedback={visibleAvatarFeedback}
      onDismissAvatarLaunchFeedback={() => setAvatarFeedback(null)}
      agentCenterSession={agentCenterSession}
      agentCenterNavigationRef={agentCenterNavigationRef}
      resourcePackPresentation={resourcePackPresentation}
      resourcePackPlacementKey={readyResourcePackPlacementKey}
      onDraftChange={value => {
        if (currentScope.current !== scopeKey) return;
        draftByPartner.current.set(draftKey, value);
        composerDraft.current = value;
        setDraft(value);
      }}
      captureSubmitIntent={captureSubmitIntent}
      onSubmit={(text, attachment, intent, options) => handleSubmit(text, attachment, undefined, intent, options)}
      onTranscribeVoice={async (audioBytes, mimeType, signal) => {
        const agentHandle = evidence.conversation.agentHandle;
        const conversationAnchorId = evidence.conversation.conversationAnchorId;
        if (!agentHandle || !conversationAnchorId) throw new Error('Runtime conversation is unavailable.');
        const requestId = await bindings.app.commands.allocateTurnRequestId();
        if (!runtimeSignal) throw new DOMException('Runtime disconnected.', 'AbortError');
        const scopedSignal = AbortSignal.any([runtimeSignal, signal]);
        scopedSignal.throwIfAborted();
        const result = await bindings.app.commands.transcribeVoice({
          agentHandle,
          conversationAnchorId,
          requestId,
          mimeType,
          audioBytes,
        }, { signal: scopedSignal });
        if (scopedSignal.aborted || latestConversationIdentityRef.current.agentHandle !== agentHandle ||
          latestConversationIdentityRef.current.conversationAnchorId !== conversationAnchorId) {
          throw new DOMException('Voice transcription is no longer current.', 'AbortError');
        }
        return result.text;
      }}
      onStopChat={handleStopChat}
      onSelectLocalAgent={handleSelectLocalAgent}
      onDesktopOpenRuntimeSettings={bindings.app.commands.openDesktopRuntimeSettings}
      onRetryAgentCenter={handleRetryAgentCenter}
      onResourcePackPlacementReady={(placementKey) => {
        const acknowledge = bindings.app.commands.acknowledgeResourcePackPlacement;
        if (!acknowledge || pendingResourcePackPlacement?.placementKey !== placementKey) return;
        sendResourcePackPlacementAck(acknowledge, {
          status: 'ready',
          reasonCode: 'resource-pack-placement-ready',
        });
        setPendingResourcePackPlacement(null);
      }}
      onDesktopOpenSelectPartner={bindings.app.commands.openDesktopSelectPartner}
      onAvatarLaunch={bindings.app.commands.launchAvatar ? () => void handleAvatarLaunch() : undefined}
    />
    <ZhiyuDisplayDialog
      prompt={visibleAvatarSwitchConfirmation ? avatarSwitchConfirmation.prompt : null}
      partner={targetName || '当前伙伴'}
      onResolve={settleAvatarSwitchConfirmation}
    />
    </>
  );
}

function sendResourcePackPlacementAck(
  acknowledge: (ack: ZhiyuResourcePackPlacementAck) => void,
  ack: ZhiyuResourcePackPlacementAck,
): void {
  acknowledge(ack);
}

function resourcePackPlacementFailureReason(
  error: unknown,
): Extract<ZhiyuResourcePackPlacementAck, { status: 'failed' }>['reasonCode'] {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const code = typeof record.code === 'string' ? record.code : '';
  return code === 'ZHIYU_RESOURCE_PACK_PLACEMENT_SESSION_UNAVAILABLE'
    ? 'destination-session-failed'
    : 'agent-resolution-failed';
}
