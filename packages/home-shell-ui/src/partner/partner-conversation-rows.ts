import {
  createConversationRowProjector, localAppConversationMessageState,
  type CanonicalConversationProjection, type ConversationCanonicalMessage,
  type createCanonicalConversationMediaReader,
} from '@nimiplatform/kit/features/chat/headless';
import type { NimiLocalAppAgentHandle } from '@nimiplatform/kit/core/sdk-contract';
import type { HomePartner } from './use-home-partners.js';

export type PartnerMediaReader = ReturnType<typeof createCanonicalConversationMediaReader>;

export function createPartnerRows() {
  const project = createConversationRowProjector<ConversationCanonicalMessage>();
  return (partner: HomePartner, targetId: NimiLocalAppAgentHandle, view: CanonicalConversationProjection, media: PartnerMediaReader) => {
    const voices = new Map(view.voices.map(voice => [voice.messageId, voice]));
    const sessionId = view.conversationAnchorId;
    const identity = { sessionId, targetId, source: 'agent' as const, createdAt: '' };
    const replies = new Set<string>();
    const rows = view.messages.map(message => {
      const { turn, textPending, stopped, mediaRunning } = localAppConversationMessageState(view, message);
      const text = message.parts.find(part => part.kind === 'text')?.text ?? '';
      const image = message.parts.find(part => part.kind === 'artifact-ref');
      const mediaUrl = image && media.get(image.artifactId).mediaUrl;
      const assistant = message.role === 'assistant';
      if (assistant && !image) replies.add(message.turnId);
      const voice = assistant && !image ? voices.get(message.messageId) : undefined;
      return project(message, [sessionId, partner, turn, mediaUrl, voice, textPending, mediaRunning], () => ({
        ...identity, id: message.messageId, role: message.role === 'app' ? 'system' : message.role,
        text, kind: image ? 'image' : 'text',
        status: !message.partial ? 'complete' : textPending ? 'streaming' : stopped ? 'canceled' : 'error',
        ...(assistant && { senderKind: 'agent', senderName: partner.displayName, senderAvatarUrl: partner.avatarUrl }),
        metadata: {
          canonicalConversationAnchorId: sessionId, canonicalTurnId: message.turnId,
          canonicalTurnStatus: turn?.status, canonicalMessageCommitted: true,
          canonicalQuote: message.quote, canonicalPartial: message.partial, canonicalMediaRunning: mediaRunning,
          ...(image && { mediaUrl, caption: text }),
          ...(voice && { canonicalVoiceState: voice.state, canonicalVoiceArtifactId: voice.artifactId }),
        },
      }));
    });

    // An unfinished or interrupted turn may have no saved reply yet. Keep it at
    // the original turn position, even when a later turn has already started.
    const order = new Map(view.turns.map((turn, index) => [turn.turnId, index]));
    for (const turn of view.turns) {
      if (replies.has(turn.turnId)) continue;
      const text = view.transientByTurn[turn.turnId]?.text;
      const stopped = turn.status === 'interrupted' && turn.terminalReason === 'user_cancel';
      if (!text && !((turn.origin === 'user' || turn.origin === 'app') && (stopped || turn.status === 'failed'))) continue;
      rows.push(project(turn, [sessionId, text], () => ({
        ...identity, id: 'canonical-turn:' + turn.turnId, role: 'assistant', kind: 'text', text: text ?? '',
        status: turn.status === 'active' ? 'streaming' : stopped ? 'canceled' : 'error',
        metadata: { canonicalTurnId: turn.turnId, canonicalPartial: true },
      })));
    }
    const saved = new Set(view.messages.map(message => message.messageId));
    for (const action of view.actions) {
      if (action.projectionMessageId && saved.has(action.projectionMessageId)) continue;
      const id = action.projectionMessageId ?? JSON.stringify([action.turnId, action.actionId]);
      const mediaUrl = action.artifactId && media.get(action.artifactId).mediaUrl;
      const pending = action.status === 'planned' || action.status === 'started';
      rows.push(project(action, [sessionId, mediaUrl], () => ({
        ...identity, id, role: 'assistant', text: '', kind: pending ? 'image-pending' : 'image',
        status: pending ? 'pending' : action.status === 'failed' ? 'error' : 'complete',
        metadata: { canonicalTurnId: action.turnId, mediaUrl },
      })));
    }
    if (rows.length !== view.messages.length) {
      const rank = (row: ConversationCanonicalMessage) => order.get(String(row.metadata?.canonicalTurnId)) ?? order.size;
      rows.sort((a, b) => rank(a) - rank(b));
    }
    return rows;
  };
}
