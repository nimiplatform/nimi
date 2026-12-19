import { observeLocalAppConversation, type LocalAppConversationObservation } from './local-app-conversation-session.js';
import { createConversationRowProjector, localAppConversationMessageState, type CanonicalConversationProjection } from './local-app-conversation-projection.js';
import type {
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppClient,
  NimiLocalAppConversationInputPart,
  NimiLocalAppConversationMessage,
} from '@nimiplatform/kit/core/sdk-contract';
import type { ConversationCanonicalMessage } from '../types.js';

export type AppConversationEntryStatus =
  | 'idle'
  | 'loading-references'
  | 'select-reference'
  | 'opening'
  | 'ready'
  | 'failed'
  | 'stale'
  | 'disposed';

export type AppConversationEntryClient = Pick<NimiLocalAppClient, 'agents' | 'conversation'>;

export type AppConversationEntryState = Readonly<{
  status: AppConversationEntryStatus;
  references: readonly NimiLocalAppAgentReference[];
  selectedReference: NimiLocalAppAgentReference | null;
  conversationAnchorId: string | null;
  throughSequence: string | null;
  activeTurnId: string | null;
  truncatedBefore: boolean;
  messages: readonly ConversationCanonicalMessage[];
  pendingAttachment: AppConversationPendingAttachment | null;
  recording: boolean;
  error: string | null;
  actionError: string | null;
  lastTurnFailure: Readonly<{ turnId: string; reasonCode: string; canRegenerate: boolean; hasReply:boolean }> | null;
}>;

export type AppConversationPendingAttachment = Readonly<{
  artifactId: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  displayName: string | null;
}>;

export type AppConversationHostPlaybackInput = Readonly<{
  conversationAnchorId: string;
  messageId: string;
  mimeType: string;
  bytes: Uint8Array;
}>;

export type AppConversationHostUnavailable = Readonly<{
  status: 'unavailable';
  reasonCode: string;
  message: string | null;
}>;

export type AppConversationHostImagePickResult = AppConversationHostUnavailable | Readonly<{
  status: 'selected';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  displayName?: string;
  bytes: Uint8Array;
}>;

export type AppConversationHostRecordingResult = AppConversationHostUnavailable | Readonly<{
  status: 'recorded';
  mimeType: string;
  bytes: Uint8Array;
}>;

export type AppConversationHostPreviewResult = AppConversationHostUnavailable | Readonly<{
  status: 'ready';
  previewHandle: string;
  mediaUrl: string;
}>;

export type AppConversationHostPlaybackResult = AppConversationHostUnavailable | Readonly<{
  status: 'playing';
}>;

/**
 * Host mechanics receive no Agent identity or authorization material. Runtime
 * still owns upload, transcription, artifact reads, and voice rendering.
 */
export type AppConversationHostPort = Readonly<{
  playback: Readonly<{
    play: (input: AppConversationHostPlaybackInput) => Promise<AppConversationHostPlaybackResult>;
    stop: () => Promise<void>;
  }>;
  preview: Readonly<{
    materialize: (input: Readonly<{
      mimeType: string;
      bytes: Uint8Array;
    }>) => Promise<AppConversationHostPreviewResult>;
    release: (input: Readonly<{ previewHandle: string }>) => Promise<void>;
  }>;
  attachments: Readonly<{
    pickImage: () => Promise<AppConversationHostImagePickResult>;
  }>;
  voiceInput: Readonly<{
    start: (
      onInterrupted: (reason: AppConversationHostUnavailable) => void,
    ) => Promise<Readonly<{ status: 'recording' }> | AppConversationHostUnavailable>;
    finish: () => Promise<AppConversationHostRecordingResult>;
    cancel: () => Promise<void>;
  }>;
}>;

export type AppConversationVoicePlaybackResult =
  | Readonly<{ status: 'played' }>
  | Readonly<{
      status: 'unavailable';
      reasonCode: string;
      message: string | null;
    }>;

export type AppConversationTranscriptionResult = AppConversationHostUnavailable | Readonly<{
  status: 'recording';
}> | Readonly<{
  status: 'transcribed';
  text: string;
}>;

export type AppConversationEntrySession = Readonly<{
  getState: () => AppConversationEntryState;
  observe: (observer: (state: AppConversationEntryState) => void) => () => void;
  loadReferences: () => Promise<void>;
  selectReference: (agentHandle: NimiLocalAppAgentHandle) => Promise<void>;
  clearSelection: () => Promise<void>;
  send: (input: Readonly<{
    requestId: string;
    parts: readonly NimiLocalAppConversationInputPart[];
  }>) => Promise<{ readonly turnId: string }>;
  regenerate: (input: Readonly<{ requestId: string; turnId: string }>) => Promise<{ readonly turnId: string }>;
  interrupt: () => Promise<void>;
  pickAttachment: () => Promise<AppConversationPendingAttachment | AppConversationHostUnavailable>;
  clearAttachment: () => void;
  recordAndTranscribe: (input: Readonly<{
    action: 'start' | 'finish';
    requestId: string;
  }>) => Promise<AppConversationTranscriptionResult>;
  cancelVoice: () => Promise<void>;
  playVoice: (input: Readonly<{
    messageId: string;
    requestId: string;
  }>) => Promise<AppConversationVoicePlaybackResult>;
  dispose: () => Promise<void>;
}>;

type ActiveEntrySession = {
  readonly epoch: number;
  voiceAction?: AbortController;
  readonly reference: NimiLocalAppAgentReference;
  readonly conversationAnchorId: string;
  observation: LocalAppConversationObservation | null;
  readonly previews: Map<string, Extract<AppConversationHostPreviewResult, { status: 'ready' }>>;
  readonly previewRequests: Set<string>;
  settle: () => void;
};

const EMPTY_STATE: AppConversationEntryState = Object.freeze({
  status: 'idle',
  references: Object.freeze([]),
  selectedReference: null,
  conversationAnchorId: null,
  throughSequence: null,
  activeTurnId: null,
  truncatedBefore: false,
  messages: Object.freeze([]),
  pendingAttachment: null,
  recording: false,
  error: null,
  actionError: null,
  lastTurnFailure: null,
});

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

function freezeState(state: AppConversationEntryState): AppConversationEntryState {
  return Object.freeze({
    ...state,
    references: Object.freeze([...state.references]),
    messages: Object.freeze([...state.messages]),
  });
}

function projectCommittedMessage(input: {
  readonly reference: NimiLocalAppAgentReference;
  readonly conversationAnchorId: string;
  readonly message: NimiLocalAppConversationMessage;
  readonly mediaUrl?: string;
}): ConversationCanonicalMessage {
  const text = input.message.parts.find((part) => part.kind === 'text');
  const image = input.message.parts.find((part) => part.kind === 'artifact-ref');
  const metadata = image
    ? Object.freeze({
        conversationAnchorId: input.conversationAnchorId,
        turnId: input.message.turnId,
        artifactId: image.artifactId,
        mediaKind: image.mediaKind,
        mimeType: image.mimeType,
        displayName: image.displayName,
        ...(text?.text ? { caption: text.text } : {}),
        ...(input.mediaUrl ? { mediaUrl: input.mediaUrl } : {}),
      })
    : Object.freeze({
        conversationAnchorId: input.conversationAnchorId,
        turnId: input.message.turnId,
      });
  return Object.freeze({
    id: input.message.messageId,
    sessionId: input.conversationAnchorId,
    targetId: input.reference.agentHandle,
    source: 'agent' as const,
    role: input.message.role === 'app' ? 'system' as const : input.message.role,
    text: text?.text ?? image?.displayName ?? '',
    // Canonical Conversation does not project wall-clock message time. An
    // empty value keeps the reusable shell from inventing one.
    createdAt: '',
    status: 'complete' as const,
    kind: image ? 'image' as const : 'text' as const,
    senderName: input.message.role === 'app' ? 'App' : input.message.role === 'assistant'
      ? input.reference.displayName
      : null,
    senderAvatarUrl: input.message.role === 'assistant'
      ? input.reference.avatarUrl
      : null,
    senderKind: input.message.role === 'assistant' ? 'agent' as const : null,
    metadata,
  });
}

export function createAppConversationEntrySession(input: Readonly<{
  client: AppConversationEntryClient;
  hostPort: AppConversationHostPort;
}>): AppConversationEntrySession {
  let state = EMPTY_STATE;
  const committedRow = createConversationRowProjector<ConversationCanonicalMessage>();
  let epoch = 0;
  let active: ActiveEntrySession | null = null;
  let disposed = false;
  const observers = new Set<(state: AppConversationEntryState) => void>();

  const publish = (next: AppConversationEntryState) => {
    state = freezeState(next);
    observers.forEach((observer) => observer(state));
  };

  const publishActionError = (error: unknown, fallback: string) => {
    if (disposed) return;
    publish({ ...state, actionError: errorMessage(error, fallback) });
  };

  const releaseHostMechanics = async (session: ActiveEntrySession): Promise<void> => {
    const releases = [
      Promise.resolve().then(() => input.hostPort.playback.stop()),
      Promise.resolve().then(() => input.hostPort.voiceInput.cancel()),
      ...Array.from(session.previews.values(), (preview) => (
        Promise.resolve().then(() => input.hostPort.preview.release({ previewHandle: preview.previewHandle }))
      )),
    ];
    session.previews.clear();
    const results = await Promise.allSettled(releases);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected && !disposed) {
      publishActionError(rejected.reason, 'Host media mechanics could not be released.');
    }
  };

  const releaseActive = async (): Promise<void> => {
    const previous = active;
    active = null;
    if (!previous) return;
    let cancelError: unknown = null;
    try {
      previous.voiceAction?.abort();
      previous.voiceAction = undefined;
      previous.observation?.close();
      previous.settle();
    } catch (error) {
      cancelError = error;
    }
    await releaseHostMechanics(previous);
    if (cancelError) throw cancelError;
  };

  const markSessionFailure = (
    session: ActiveEntrySession,
    status: 'failed' | 'stale',
    message: string,
  ) => {
    if (active !== session || disposed) return;
    const currentAction = session.voiceAction;
    session.voiceAction = undefined;
    currentAction?.abort();
    void Promise.resolve().then(() => input.hostPort.voiceInput.cancel()).catch(() => {});
    publish({ ...state, status, recording: false, error: message });
    session.settle();
  };

  const materializeCommittedMessage = async (
    session: ActiveEntrySession,
    message: NimiLocalAppConversationMessage,
  ): Promise<ConversationCanonicalMessage | null> => {
    const image = message.parts.find((part) => part.kind === 'artifact-ref');
    if (!image) {
      return projectCommittedMessage({
        reference: session.reference,
        conversationAnchorId: session.conversationAnchorId,
        message,
      });
    }
    const artifact = await input.client.conversation.readArtifact({
      agentHandle: session.reference.agentHandle,
      conversationAnchorId: session.conversationAnchorId,
      artifactId: image.artifactId,
    });
    if (active !== session || session.epoch !== epoch || disposed) return null;
    if (artifact.artifactId !== image.artifactId
      || artifact.mimeType !== image.mimeType
      || !artifact.mimeType.startsWith('image/')
      || artifact.bytes.byteLength === 0) {
      throw new Error('Committed Conversation image artifact is invalid.');
    }
    const preview = await input.hostPort.preview.materialize({
      mimeType: artifact.mimeType,
      bytes: artifact.bytes,
    });
    if (preview.status === 'unavailable') {
      throw new Error(preview.message || preview.reasonCode);
    }
    const previewHandleValid = typeof preview.previewHandle === 'string' && Boolean(preview.previewHandle.trim());
    const mediaUrlValid = typeof preview.mediaUrl === 'string'
      && Boolean(preview.mediaUrl.trim())
      && preview.mediaUrl.trim() === preview.mediaUrl;
    if (!previewHandleValid || !mediaUrlValid) {
      if (previewHandleValid) {
        await input.hostPort.preview.release({ previewHandle: preview.previewHandle }).catch(() => {});
      }
      throw new Error('Host image preview materialization is invalid.');
    }
    if (active !== session || session.epoch !== epoch || disposed) {
      await input.hostPort.preview.release({ previewHandle: preview.previewHandle }).catch(() => {});
      return null;
    }
    const previous = session.previews.get(message.messageId);
    if (previous) {
      await input.hostPort.preview.release({ previewHandle: previous.previewHandle }).catch((error) => {
        publishActionError(error, 'Previous Host image preview could not be released.');
      });
    }
    session.previews.set(message.messageId, preview);
    return projectCommittedMessage({
      reference: session.reference,
      conversationAnchorId: session.conversationAnchorId,
      message,
      mediaUrl: preview.mediaUrl,
    });
  };

  const projectSession = (session: ActiveEntrySession, projection: CanonicalConversationProjection) => {
    if (active !== session || disposed || session.epoch !== epoch) return;
    const answered = new Set<string>();
    const inputPositions = new Map<string, number>();
    const committed = projection.messages.map((message, index) => {
      if (message.role === 'assistant' && message.parts.some(part => part.kind === 'text')) answered.add(message.turnId);
      if (message.role === 'user' || message.role === 'app') inputPositions.set(message.turnId, index);
      const presentation = localAppConversationMessageState(projection, message);
      const mediaUrl = session.previews.get(message.messageId)?.mediaUrl;
      return committedRow(message, [session.reference, session.conversationAnchorId, mediaUrl, presentation.textPending, presentation.stopped, presentation.mediaRunning], () => {
        const mapped = projectCommittedMessage({
          reference: session.reference, conversationAnchorId: session.conversationAnchorId, message, mediaUrl,
        });
        return {
          ...mapped,
          status: !message.partial ? 'complete' : presentation.textPending ? 'streaming' : presentation.stopped ? 'canceled' : 'error',
          metadata: { ...mapped.metadata, canonicalPartial: message.partial, canonicalMediaRunning: presentation.mediaRunning },
        };
      });
    });
    // A stopped or empty failed turn (including a retry reusing inputTurnId) has
    // no canonical assistant message. Keep its row in Runtime turn order so a
    // failed retry never jumps past later messages.
    const turnOrder = new Map<string, number>();
    projection.turns.forEach((turn, index) => {
      turnOrder.set(turn.turnId, index);
    });
    const ordered: Array<{ row: ConversationCanonicalMessage; order: number | undefined }> = committed.map((row, index) => ({
      row,
      order: turnOrder.get(projection.messages[index]!.turnId),
    }));
    for (const turn of projection.turns) {
      const transient = projection.transientByTurn[turn.turnId];
      if (turn.origin !== 'user' && turn.origin !== 'app' && !transient?.text.trim()) continue;
      if (answered.has(turn.turnId)) continue;
      const stopped = turn.status === 'interrupted' && turn.terminalReason === 'user_cancel';
      const position = inputPositions.get(turn.turnId);
      const failedWithInput = turn.status === 'failed' && (position !== undefined || Boolean(turn.inputTurnId));
      if (!transient && !stopped && !failedWithInput) continue;
      const row: ConversationCanonicalMessage = {
        id: `canonical-turn:${turn.turnId}`, sessionId: session.conversationAnchorId, targetId: session.reference.agentHandle,
        source: 'agent', role: 'assistant', text: transient?.text ?? '', createdAt: '', kind: 'text',
        status: turn.status === 'active' ? 'streaming' : stopped ? 'canceled' : 'error',
        metadata: { turnId: turn.turnId, canonicalPartial: true, canonicalMediaRunning: false },
      };
      const order = turnOrder.get(turn.turnId);
      const insertAt = order === undefined
        ? -1
        : ordered.findIndex((entry) => entry.order !== undefined && entry.order > order);
      ordered.splice(insertAt < 0 ? ordered.length : insertAt, 0, { row, order });
    }
    const messages = ordered.map((entry) => entry.row);
    const latest = [...projection.turns].reverse().find(turn => turn.origin === 'user' || turn.origin === 'app'
      || projection.transientByTurn[turn.turnId]?.text.trim()
      || projection.messages.some(message => message.turnId === turn.turnId && message.role === 'assistant'));
    const failed = latest?.status === 'failed' ? latest : undefined;
    publish({ ...state, status: 'ready', conversationAnchorId: projection.conversationAnchorId,
      throughSequence: projection.throughSequence, activeTurnId: projection.state.textTurnId,
      messages, truncatedBefore: projection.truncatedBefore, error: null,
      lastTurnFailure: failed?.reasonCode ? { turnId: failed.turnId, reasonCode: failed.reasonCode, canRegenerate: failed.canRegenerate,hasReply:projection.messages.some(message=>message.turnId===failed.turnId&&message.role==='assistant') } : null });
    for (const message of projection.messages) {
      if (!message.parts.some(part => part.kind === 'artifact-ref') || session.previewRequests.has(message.messageId)) continue;
      session.previewRequests.add(message.messageId);
      void materializeCommittedMessage(session, message).then(preview => {
        if (!preview || active !== session || disposed) return;
        publish({ ...state, messages: state.messages.map(value => value.id === message.messageId ? { ...value, metadata: { ...value.metadata, ...preview.metadata } } : value) });
      }).catch(error => {
        if (active === session && !disposed) publishActionError(error, 'Image preview is unavailable. Text is kept.');
      });
    }
  };

  const loadReferences = async () => {
    if (disposed) return;
    const currentEpoch = ++epoch;
    publish({
      ...EMPTY_STATE,
      status: 'loading-references',
    });
    try {
      await releaseActive();
      if (disposed || currentEpoch !== epoch) return;
      const references = await input.client.agents.listReferences();
      if (disposed || currentEpoch !== epoch) return;
      publish({
        ...EMPTY_STATE,
        status: 'select-reference',
        references,
      });
    } catch (error) {
      if (disposed || currentEpoch !== epoch) return;
      publish({
        ...EMPTY_STATE,
        status: 'failed',
        error: errorMessage(error, 'Current Agents could not be loaded.'),
      });
    }
  };

  const selectReference = async (agentHandle: NimiLocalAppAgentHandle) => {
    if (disposed) return;
    const reference = state.references.find((candidate) => candidate.agentHandle === agentHandle) ?? null;
    const currentEpoch = ++epoch;
    publish({
      ...state,
      status: 'opening',
      selectedReference: reference,
      conversationAnchorId: null,
      throughSequence: null,
      activeTurnId: null,
      truncatedBefore: false,
      messages: Object.freeze([]),
      pendingAttachment: null,
      recording: false,
      error: reference ? null : 'Selected Agent reference is no longer current.',
      actionError: null,
    });
    try {
      await releaseActive();
      if (disposed || currentEpoch !== epoch) return;
      if (!reference) {
        publish({
          ...state,
          status: 'stale',
          selectedReference: null,
          error: 'Selected Agent reference is no longer current.',
        });
        return;
      }
      const opened = await input.client.conversation.open({ agentHandle: reference.agentHandle });
      if (disposed || currentEpoch !== epoch) return;
      const scope = {
        agentHandle: reference.agentHandle,
        conversationAnchorId: opened.conversationAnchorId,
      } as const;
      const session: ActiveEntrySession = {
        epoch: currentEpoch, reference, conversationAnchorId: opened.conversationAnchorId,
        observation: null, previews: new Map(), previewRequests: new Set(), settle: () => {},
      };
      active = session;
      await new Promise<void>(resolve => {
        session.settle = resolve;
        session.observation = observeLocalAppConversation({ conversation: input.client.conversation, scope,
          onProjection: projection => projectSession(session, projection),
          onStatus: (status, error) => {
            if (active !== session || disposed) return;
            if (status === 'error') markSessionFailure(session, 'failed', errorMessage(error, 'Conversation connection is unavailable.'));
            if (status === 'ready' || status === 'error') resolve();
          },
        });
      });
    } catch (error) {
      if (disposed || currentEpoch !== epoch) return;
      const session = active;
      if (session?.epoch === currentEpoch) {
        markSessionFailure(session, 'failed', errorMessage(error, 'Conversation session is unavailable.'));
        return;
      }
      publish({
        ...state,
        status: 'failed',
        conversationAnchorId: null,
        throughSequence: null,
        activeTurnId: null,
        truncatedBefore: false,
        messages: Object.freeze([]),
        pendingAttachment: null,
        recording: false,
        error: errorMessage(error, 'Conversation session is unavailable.'),
        actionError: null,
      });
    }
  };

  const requireReadySession = (): ActiveEntrySession => {
    if (!active || state.status !== 'ready' || !state.selectedReference
      || state.conversationAnchorId !== active.conversationAnchorId) {
      throw new Error('Conversation session is not ready.');
    }
    return active;
  };

  const send = async (sendInput: Readonly<{
    requestId: string;
    parts: readonly NimiLocalAppConversationInputPart[];
  }>) => {
    let session: ActiveEntrySession | null = null;
    try {
      session = requireReadySession();
      publish({ ...state, actionError: null });
      const accepted = await input.client.conversation.send({
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
        requestId: sendInput.requestId,
        parts: sendInput.parts,
      });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before send completed.');
      }
      const pendingArtifactId = state.pendingAttachment?.artifactId;
      if (pendingArtifactId && sendInput.parts.some((part) => (
        part.kind === 'artifact-ref' && part.artifactId === pendingArtifactId
      ))) {
        publish({ ...state, pendingAttachment: null });
      }
      return accepted;
    } catch (error) {
      if (!session || (active === session && session.epoch === epoch)) {
        publishActionError(error, 'Message could not be sent.');
      }
      throw error;
    }
  };

  const regenerate = async (request: Readonly<{ requestId: string; turnId: string }>) => {
    const session = requireReadySession();
    try {
      const result = await input.client.conversation.send({ agentHandle: session.reference.agentHandle, conversationAnchorId: session.conversationAnchorId, requestId: request.requestId, retryOfTurnId: request.turnId });
      if (active !== session || session.epoch !== epoch) throw new Error('Conversation changed.');
      return result;
    } catch (error) { if (active === session && session.epoch === epoch) publishActionError(error, 'The reply could not be regenerated.'); throw error; }
  };

  const interrupt = async () => {
    let session: ActiveEntrySession | null = null;
    try {
      session = requireReadySession();
      publish({ ...state, actionError: null });
      if (!state.activeTurnId) throw new Error('There is no active text turn to stop.');
      await input.client.conversation.interruptTurn({
        expectedTurnId: state.activeTurnId,
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
      });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before interrupt completed.');
      }
    } catch (error) {
      if (!session || (active === session && session.epoch === epoch)) {
        publishActionError(error, 'Conversation could not be interrupted.');
      }
      throw error;
    }
  };

  const pickAttachment = async (): Promise<AppConversationPendingAttachment | AppConversationHostUnavailable> => {
    let session: ActiveEntrySession | null = null;
    try {
      session = requireReadySession();
      publish({ ...state, actionError: null });
      const picked = await input.hostPort.attachments.pickImage();
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before attachment selection completed.');
      }
      if (picked.status === 'unavailable') {
        publish({
          ...state,
          actionError: picked.message || picked.reasonCode,
        });
        return picked;
      }
      const uploaded = await input.client.conversation.uploadAttachment({
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
        mimeType: picked.mimeType,
        ...(picked.displayName ? { displayName: picked.displayName } : {}),
        bytes: picked.bytes,
      });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before attachment upload completed.');
      }
      const pendingAttachment = Object.freeze({
        artifactId: uploaded.artifactId,
        mimeType: picked.mimeType,
        displayName: picked.displayName ?? null,
      });
      publish({ ...state, pendingAttachment, actionError: null });
      return pendingAttachment;
    } catch (error) {
      if (!session || (active === session && session.epoch === epoch)) {
        publishActionError(error, 'Image attachment is unavailable.');
      }
      throw error;
    }
  };

  const clearAttachment = () => {
    if (disposed || state.pendingAttachment === null) return;
    publish({ ...state, pendingAttachment: null });
  };

  const cancelVoice = async (): Promise<void> => {
    const session = active;
    if (!session) return;
    const currentAction = session.voiceAction;
    session.voiceAction = undefined;
    currentAction?.abort();
    await Promise.resolve().then(() => input.hostPort.voiceInput.cancel()).catch(() => {});
    if (!disposed && active === session && session.epoch === epoch && state.recording) {
      publish({ ...state, recording: false });
    }
  };

  const recordAndTranscribe = async (recordInput: Readonly<{
    action: 'start' | 'finish';
    requestId: string;
  }>): Promise<AppConversationTranscriptionResult> => {
    let session: ActiveEntrySession | null = null;
    let action: AbortController | null = null;
    try {
      session = requireReadySession();
      const start = recordInput.action === 'start';
      const allowed = (start && !session.voiceAction) || (recordInput.action === 'finish' && state.recording);
      if (!allowed) {
        return { status: 'unavailable', reasonCode: 'RECORDING_ACTION_UNAVAILABLE', message: null };
      }
      action = new AbortController();
      session.voiceAction = action;
      const currentSession = session;
      const currentAction = action;
      const ownsAction = () => !disposed && active === currentSession && currentSession.epoch === epoch && currentSession.voiceAction === currentAction && !currentAction.signal.aborted;
      publish({ ...state, recording: false, actionError: null });
      let interrupted: AppConversationHostUnavailable | undefined;
      const recorded = start
        ? await input.hostPort.voiceInput.start(reason => {
          if (!ownsAction()) return;
          interrupted = reason;
          currentSession.voiceAction = undefined;
          publish({ ...state, recording: false, actionError: reason.message || reason.reasonCode });
        })
        : await input.hostPort.voiceInput.finish();
      if (active !== session || session.epoch !== epoch) {
        if (recorded.status === 'recording') {
          await Promise.resolve().then(() => input.hostPort.voiceInput.cancel()).catch(() => {});
        }
        throw new Error('Conversation session changed before voice recording completed.');
      }
      if (action.signal.aborted) {
        if (recorded.status === 'recording') {
          await Promise.resolve().then(() => input.hostPort.voiceInput.cancel()).catch(() => {});
        }
        return Object.freeze({ status: 'unavailable' as const, reasonCode: 'RECORDING_CANCELLED', message: null });
      }
      if (interrupted) return interrupted;
      if (recorded.status === 'unavailable') {
        session.voiceAction = undefined;
        if (recorded.reasonCode === 'RECORDING_CANCELLED') {
          publish({ ...state, recording: false });
        } else {
          publish({ ...state, recording: false, actionError: recorded.message || recorded.reasonCode });
        }
        return recorded;
      }
      if (recorded.status === 'recording') {
        publish({ ...state, recording: true, actionError: null });
        return recorded;
      }
      const transcribed = await input.client.conversation.transcribeVoice({
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
        requestId: recordInput.requestId,
        mimeType: recorded.mimeType,
        audioBytes: recorded.bytes,
      }, { signal: action.signal });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before voice transcription completed.');
      }
      if (action.signal.aborted) {
        return Object.freeze({ status: 'unavailable' as const, reasonCode: 'RECORDING_CANCELLED', message: null });
      }
      session.voiceAction = undefined;
      return Object.freeze({ status: 'transcribed' as const, text: transcribed.text });
    } catch (error) {
      if (action?.signal.aborted && (!session || (active === session && session.epoch === epoch))) {
        return Object.freeze({ status: 'unavailable' as const, reasonCode: 'RECORDING_CANCELLED', message: null });
      }
      if (!session || (active === session && session.epoch === epoch)) {
        if (session && session.voiceAction === action) session.voiceAction = undefined;
        publish({
          ...state,
          recording: false,
          actionError: errorMessage(error, 'Recorded voice transcription is unavailable.'),
        });
      }
      throw error;
    }
  };

  const playVoice = async (voiceInput: Readonly<{
    messageId: string;
    requestId: string;
  }>): Promise<AppConversationVoicePlaybackResult> => {
    let session: ActiveEntrySession | null = null;
    try {
      session = requireReadySession();
      if (!state.messages.some((message) => message.id === voiceInput.messageId
        && message.role === 'assistant' && message.status === 'complete' && message.kind === 'text')) {
        throw new Error('Voice playback requires a current committed message.');
      }
      publish({ ...state, actionError: null });
      const rendered = await input.client.conversation.renderVoice({
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
        messageId: voiceInput.messageId,
        requestId: voiceInput.requestId,
      });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before voice render completed.');
      }
      if (rendered.status === 'unavailable') {
        return Object.freeze({
          status: 'unavailable' as const,
          reasonCode: rendered.reasonCode,
          message: rendered.message,
        });
      }
      const artifact = await input.client.conversation.readArtifact({
        agentHandle: session.reference.agentHandle,
        conversationAnchorId: session.conversationAnchorId,
        artifactId: rendered.artifactId,
      });
      if (active !== session || session.epoch !== epoch) {
        throw new Error('Conversation session changed before voice artifact read completed.');
      }
      if (!artifact.mimeType.startsWith('audio/') || artifact.bytes.byteLength === 0) {
        throw new Error('Conversation voice artifact is unavailable.');
      }
      const playback = await input.hostPort.playback.play(Object.freeze({
        conversationAnchorId: session.conversationAnchorId,
        messageId: voiceInput.messageId,
        mimeType: artifact.mimeType,
        bytes: artifact.bytes,
      }));
      if (active !== session || session.epoch !== epoch) {
        await input.hostPort.playback.stop();
        throw new Error('Conversation session changed before voice playback started.');
      }
      if (playback.status === 'unavailable') {
        return Object.freeze({
          status: 'unavailable' as const,
          reasonCode: playback.reasonCode,
          message: playback.message,
        });
      }
      return Object.freeze({ status: 'played' as const });
    } catch (error) {
      if (!session || (active === session && session.epoch === epoch)) {
        publishActionError(error, 'Voice playback is unavailable.');
      }
      throw error;
    }
  };

  const clearSelection = async () => {
    if (disposed) return;
    const currentEpoch = ++epoch;
    const references = state.references;
    publish({
      ...EMPTY_STATE,
      status: 'select-reference',
      references,
    });
    try {
      await releaseActive();
    } catch (error) {
      if (!disposed && currentEpoch === epoch) {
        publish({
          ...EMPTY_STATE,
          status: 'failed',
          references,
          error: errorMessage(error, 'Conversation session could not be closed.'),
        });
      }
    }
  };

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    epoch += 1;
    try {
      await releaseActive();
    } finally {
      publish({ ...EMPTY_STATE, status: 'disposed' });
      observers.clear();
    }
  };

  return Object.freeze({
    getState: () => state,
    observe: (observer: (next: AppConversationEntryState) => void) => {
      if (disposed) return () => {};
      observers.add(observer);
      observer(state);
      return () => observers.delete(observer);
    },
    loadReferences,
    selectReference,
    clearSelection,
    send,
    regenerate,
    interrupt,
    pickAttachment,
    clearAttachment,
    recordAndTranscribe,
    cancelVoice,
    playVoice,
    dispose,
  });
}
