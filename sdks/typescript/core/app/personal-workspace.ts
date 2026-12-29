import type {
  BrainSessionEventEnvelope, PcWorkHandoffReceiver, PendingAttentionRecord, RuntimeTypedCallOptions, RuntimeTypedClient, WorkSessionRecord,
} from '../../core-generated/runtime-typed-client.js';
import { RouteAndSubmitInputRequest, RouteAndSubmitOutcome, SplitOrRedirectInputRequest } from '../../core-generated/runtime-protobuf/runtime/v1/agent_session.js';
import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';
import { projectRuntimeAgentLifecycle, runtimeEffectiveState } from './local-app-runtime-platform-configure.js';
import { PersonalAgentPreparation } from '../../core-generated/runtime-protobuf/runtime/v1/agent_service.js';
import { RoutePolicy } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import { localAppProjectionError } from './local-app-runtime-platform-validation.js';

type Reader = Pick<RuntimeTypedClient, 'getPersonalAgentReadiness' | 'getSelectedPcWorkHandoffReceiver'
  | 'listLocalAppAgentReferences' | 'setPersonalAgentPin' | 'routeAndSubmitInput'
  | 'lookupSessionSubmission' | 'splitOrRedirectInput' | 'uploadWorkAttachment' | 'readWorkAttachment'
  | 'subscribeBrainSessionEvents' | 'stopBrainSessionTurn'
  | 'getSession' | 'listSessions' | 'watchSessionOverview'>;
type ReadOptions = Pick<RuntimeTypedCallOptions, 'signal' | 'timeoutMs'>;
type View = { agentHandle?: NimiLocalAppAgentHandle; includeArchived?: boolean };
type Query = View & { workOnly?: boolean; searchQuery?: string; pageSize?: number; pageToken?: string };
type WorkInput = {
  agentHandle: NimiLocalAppAgentHandle;
  requestId: string;
  confirmedHandoffReceiverRef: string;
  workArtifactIds: string[];
  workspace?: { root: string; writable: boolean };
} & (
  | { text: string; workSessionRef?: string; createNew?: boolean; inbox?: { workSessionRef: string; maxSeq: string; turnRefs: string[] } }
  | { split: { workSessionRef: string } & ({ eventSeq: string } | { outboxId: string }) }
);

function receiver({ appId, displayName, activitySourceRef, includedWithHome }: PcWorkHandoffReceiver) {
  return { appId, displayName, activitySourceRef, includedWithHome };
}

function session(row: WorkSessionRecord) {
  const { workSessionRef, sessionKind, agentBinding, title, status, createdAt, updatedAt, archivedAt } = row;
  return { workSessionRef, sessionKind, agentBinding, title, status, createdAt, updatedAt, archivedAt, receiverOnline: row.receiverOnline,
    handoffReceiver: row.handoffReceiver ? receiver(row.handoffReceiver) : undefined };
}

function attention({ attentionId, workSessionRef, attentionKind, expiresAt, updatedAt }: PendingAttentionRecord) {
  return { attentionId, workSessionRef, attentionKind, expiresAt, updatedAt };
}

function workReceipt(workSessionRef: string, outboxId: string) {
  if (!workSessionRef || !outboxId) return localAppProjectionError('personal work receipt');
  return { kind: 'submitted', workSessionRef, outboxId } as const;
}

function inboxEvent({ seq, eventType, payloadJson }: BrainSessionEventEnvelope) {
  const payload = JSON.parse(payloadJson);
  if (!payload || typeof payload.turnRef !== 'string' || !payload.turnRef) return localAppProjectionError('inbox turn');
  const turnRef: string = payload.turnRef;
  switch (eventType) {
    case 'user_message':
    case 'assistant_message':
      if (typeof payload.text !== 'string') return localAppProjectionError('inbox message');
      return { seq, turnRef, type: eventType, text: payload.text as string } as const;
    case 'text_delta':
      if (typeof payload.delta !== 'string') return localAppProjectionError('inbox delta');
      return { seq, turnRef, type: eventType, delta: payload.delta as string } as const;
    case 'turn_error':
      return { seq, turnRef, type: eventType, reasonCode: typeof payload.reasonCode === 'string' ? payload.reasonCode as string : undefined } as const;
    case 'turn_stopped':
      return { seq, turnRef, type: eventType } as const;
    default: return localAppProjectionError('inbox event');
  }
}

// Even a Desktop owner uses the same personal projection here. Management
// operations and raw work records stay on the separate Desktop surface.
export function createPersonalWorkspaceClient(runtime: Reader) {
  return Object.freeze({
    async inventory(options?: ReadOptions) {
      const { references, pinnedAgentBinding, preparation } = await runtime.listLocalAppAgentReferences({ personalOnly: true }, options);
      const partners = references.map(({ agentHandle, agentBinding, displayName, avatarUrl, lifecycleStatus }) => ({
        agentBinding, displayName, avatarUrl: avatarUrl ?? null, lifecycleStatus: projectRuntimeAgentLifecycle(lifecycleStatus),
        agentHandle: agentHandle ? agentHandle as NimiLocalAppAgentHandle : null,
      }));
      return { partners, pinnedAgentBinding, preparation:
        preparation === PersonalAgentPreparation.PREPARING ? 'preparing' as const :
        preparation === PersonalAgentPreparation.UNAVAILABLE ? 'unavailable' as const : undefined };
    },
    async pin(agentHandle: NimiLocalAppAgentHandle | null, options?: ReadOptions) {
      return (await runtime.setPersonalAgentPin({ agentHandle: agentHandle ?? '' }, options)).pinnedAgentBinding;
    },
    async ask(input: { agentHandle: NimiLocalAppAgentHandle; requestId: string; text: string }, options?: ReadOptions) {
      const result = await runtime.routeAndSubmitInput(RouteAndSubmitInputRequest.create({
        agentHandle: input.agentHandle, requestId: input.requestId, text: input.text,
        explicitWorkSessionRef: '__general_inbox__', personalOnly: true,
      }), options);
      if (result.outcome !== RouteAndSubmitOutcome.ACCEPTED || !result.turnRef || !result.workSessionRecord) {
        return localAppProjectionError('personal question');
      }
      // A duplicate receipt has today's session head, not necessarily this
      // question's sequence. Replay until its own turnRef identifies the event.
      const lastSeq = result.deduplicated ? null : result.workSessionRecord.headSeq;
      return { workSessionRef: result.resolvedWorkSessionRef, turnRef: result.turnRef, lastSeq,
        afterSeq: lastSeq === null ? '0' : String(BigInt(lastSeq) - 1n) };
    },
    async inbox(agentHandle: NimiLocalAppAgentHandle, options?: ReadOptions) {
      const { workSessionRecord, recentEvents } = await runtime.getSession({
        workSessionRef: '', inboxAgentHandle: agentHandle, personalOnly: true, includeRecentEvents: true, maxEvents: 50,
      }, options);
      if (!workSessionRecord) return null;
      return { workSessionRef: workSessionRecord.workSessionRef, afterSeq: workSessionRecord.headSeq, events: recentEvents.map(inboxEvent) };
    },
    async *watchInbox(input: { workSessionRef: string; afterSeq: string }, options?: ReadOptions) {
      const source = runtime.subscribeBrainSessionEvents({
        workSessionRef: input.workSessionRef, afterSeq: input.afterSeq, personalOnly: true,
      }, options);
      for await (const event of source) yield inboxEvent(event);
    },
    async stopAnswer(input: { workSessionRef: string; turnRef: string }, options?: ReadOptions) {
      return (await runtime.stopBrainSessionTurn({
        workSessionRef: input.workSessionRef, expectedTurnRef: input.turnRef, personalOnly: true,
      }, options)).stopped;
    },
    async readiness(options?: ReadOptions) {
      const { capabilities } = await runtime.getPersonalAgentReadiness({}, options);
      return capabilities.map(({ capabilityContract, route, state }) => ({
        capabilityContract,
        route: route === RoutePolicy.CLOUD ? 'cloud' : route === RoutePolicy.EXTERNAL ? 'external' : route === RoutePolicy.LOCAL ? 'local' : null,
        state: state ? runtimeEffectiveState(state) : null,
      } as const));
    },
    async selectedReceiver(options?: ReadOptions) {
      const { selected } = await runtime.getSelectedPcWorkHandoffReceiver({}, options);
      return selected ? receiver(selected) : null;
    },
    async uploadAttachment(file: { displayName: string; mimeType: string; content: Uint8Array }, options?: ReadOptions) {
      const { attachment } = await runtime.uploadWorkAttachment(file, options);
      if (!attachment?.artifactId) return localAppProjectionError('work attachment');
      return attachment;
    },
    async readAttachment(workSessionRef: string, artifactId: string, options?: ReadOptions) {
      return (await runtime.readWorkAttachment({
        workSessionRef, artifactId, deviceId: '', capabilityNamespace: '', leaseEpoch: '0',
      }, options)).content;
    },
    async submitWork(input: WorkInput, options?: ReadOptions) {
      const { agentHandle, requestId, confirmedHandoffReceiverRef, workArtifactIds, workspace } = input;
      const common = { agentHandle, requestId, confirmedHandoffReceiverRef, workArtifactIds, personalOnly: true,
        workspaceRoot: workspace?.root ?? '', workspaceWritable: workspace?.writable ?? false };
      if ('split' in input) {
        const source = input.split;
        const result = await runtime.splitOrRedirectInput(SplitOrRedirectInputRequest.create({
          ...common, sourceWorkSessionRef: source.workSessionRef, targetSessionKind: 'pc_work',
          ...('eventSeq' in source ? { sourceEventSeq: source.eventSeq } : { sourceOutboxId: source.outboxId }),
        }), options);
        return workReceipt(result.targetWorkSessionRef, result.outboxId);
      }
      const result = await runtime.routeAndSubmitInput(RouteAndSubmitInputRequest.create({
        ...common, text: input.text, explicitWorkSessionRef: input.workSessionRef ?? '',
        entrySurface: input.createNew || input.inbox ? 'pc_work_new_session' : 'pc_work',
        cardSourceSessionRef: input.inbox?.workSessionRef ?? '', cardSourceMaxSeq: input.inbox?.maxSeq ?? '0',
        cardSourceTurnRefs: input.inbox?.turnRefs ?? [],
      }), options);
      if (result.outcome === RouteAndSubmitOutcome.AMBIGUOUS_CANDIDATES) {
        const candidates = result.candidates.map(({ workSessionRef, title, updatedAt }) => ({ workSessionRef, title, updatedAt }));
        return { kind: 'candidates', candidates } as const;
      }
      return workReceipt(result.resolvedWorkSessionRef, result.outboxId);
    },
    async lookup(requestId: string, options?: ReadOptions) {
      const { submission } = await runtime.lookupSessionSubmission({ requestId }, options);
      if (!submission) return null;
      return submission.turnRef
        ? { kind: 'question', workSessionRef: submission.resolvedWorkSessionRef, turnRef: submission.turnRef } as const
        : workReceipt(submission.resolvedWorkSessionRef, submission.outboxId);
    },
    async get(workSessionRef: string, options?: ReadOptions) {
      const { workSessionRecord, instructions, attentionItems } = await runtime.getSession({
        workSessionRef, includeRecentEvents: false, maxEvents: 0, personalOnly: true,
      }, options);
      return workSessionRecord ? { ...session(workSessionRecord), instructions, attentionItems: attentionItems.map(attention) } : null;
    },
    async list(input: Query = {}, options?: ReadOptions) {
      const { items, nextPageToken, totalVisibleCount } = await runtime.listSessions({
        personalOnly: true, agentHandle: input.agentHandle ?? '', includeArchived: input.includeArchived ?? false,
        searchQuery: input.searchQuery ?? '', sessionKinds: input.workOnly ? ['pc_work'] : [], statusFilter: '',
        pageSize: input.pageSize ?? 0, pageToken: input.pageToken ?? '',
      }, options);
      return { items: items.map(session), nextPageToken, totalVisibleCount };
    },
    async *watch(input: View = {}, options?: ReadOptions) {
      const stream = runtime.watchSessionOverview({
        personalOnly: true, agentHandle: input.agentHandle ?? '', includeArchived: input.includeArchived ?? false,
        afterOverviewSeq: '0',
      }, options);
      for await (const delta of stream) {
        const { fullBaseline, overviewSeq, removedWorkSessionRefs, upsertedSessions } = delta;
        yield { fullBaseline, overviewSeq, removedWorkSessionRefs, upsertedSessions: upsertedSessions.map(session),
          ...(delta.inventoryChanged ? { inventoryChanged: true } : {}),
          attentionItems: delta.attentionItems.map(attention), carrierOnline: delta.carrierOnline };
      }
    },
  });
}

export type NimiPersonalWorkspaceClient = ReturnType<typeof createPersonalWorkspaceClient>;
