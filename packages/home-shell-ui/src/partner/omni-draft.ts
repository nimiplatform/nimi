import type { ReactNode } from 'react';
import type { ConversationCanonicalMessage } from '@nimiplatform/kit/features/chat/headless';
import type { ActiveHomePartner, HomePartner, PersonalClient } from './use-home-partners.js';

export type OmniHumanContact = { contactId: string; displayName: string; handle?: string | null };
export type AppWork = { workSessionRef: string; title: string; archived: boolean; agentBinding: string };
export type HomeDesktopActions = {
  humanContacts: readonly OmniHumanContact[];
  openHumanDraft(contactId: string, text: string): void;
  openChat(partner: ActiveHomePartner, text: string): Promise<void>;
  established(): void;
  managePartners?: () => void;
  explorePartners?: () => void;
  chooseWorkspace(): Promise<string | null>;
  openReceiver(workSessionRef: string): void;
  searchAppWork(query: string, signal: AbortSignal): Promise<AppWork[]>;
  appendAppWork(task: AppWork, text: string, requestId: string): Promise<void>;
  modelControl: ReactNode;
};

export type HomeWorkRequest = { workSessionRef: string } | { agentBinding: string; text: string };
export type HomeChatRequest = string | Extract<HomePartner, { agentBinding: null }>;
export function homePartnerDraftKey(choice: HomePartner) {
  if (choice.agentBinding !== null) return choice.agentBinding;
  const ref = choice.sourceRef;
  if (!ref) return 'nimi';
  const owner = ref.kind === 'worldCharacter'
    ? [ref.worldEntityRef.kind, ref.worldEntityRef.worldId, ref.worldEntityRef.entityId]
    : ref.ownerAccountId;
  return JSON.stringify([ref.kind, ref.worldId, ref.id, ref.sourceHash, owner]);
}
export type OmniMode = 'ask' | 'work' | 'companion';
export const nextMode = { ask: 'work', work: 'companion', companion: 'ask' } as const;

export type WorkSource =
  | { kind: 'inbox'; agentBinding: string; text: string; workSessionRef: string; maxSeq: string; turnRefs: string[] }
  | { kind: 'split'; agentBinding: string; text: string; workSessionRef: string; outboxId?: string; eventSeq?: string }
  | { kind: 'excerpt'; agentBinding: string; text: string };

export type OmniTarget =
  | { kind: 'work'; workSessionRef: string }
  | { kind: 'app'; task: AppWork }
  | { kind: 'human'; human: OmniHumanContact }
  | WorkSource;
export type OmniDraft = {
  text: string;
  mode: OmniMode;
  target?: OmniTarget;
  files: File[];
  workspace?: string;
};
export const emptyDraft: OmniDraft = { text: '', mode: 'ask', files: [] };

export type WorkInput = Parameters<PersonalClient['submitWork']>[0];
export type PendingDelivery = {
  input: WorkInput;
  agentBinding: string;
  includedWithHome: boolean;
  draft: OmniDraft;
};
type RetainedDraft = {
  draft: OmniDraft;
  partner?: string | Extract<HomePartner, {agentBinding: null}> | null;
};
export type HomeDraftMemory = RetainedDraft & {
  previous?: RetainedDraft;
  pending?: PendingDelivery;
};

const triggers = { '@': 'human', '＠': 'human', '~': 'partner', '～': 'partner', '#': 'session', '＃': 'session' } as const;
const directive = /^#(?:include|define|ifdef|ifndef|endif|pragma|undef|elif|else|error|warning|line|region|endregion|import)\b/i;

export function parseOmniTriggerToken(text: string, caret: number) {
  const before = text.slice(0, caret);
  const token = before.match(/(?:^|\s)([@＠~～#＃])(\S*)$/u);
  if (!token) return null;
  const kind = triggers[token[1] as keyof typeof triggers];
  const query = token[2]!;
  if (query.includes('://') || kind === 'partner' && /^[\\/]/u.test(query)
    || kind === 'session' && directive.test('#' + query)) return null;
  return { kind, query, triggerStart: before.length - query.length - 1, triggerEnd: before.length };
}

export function stripOmniTriggerToken(text: string, match: NonNullable<ReturnType<typeof parseOmniTriggerToken>>) {
  return (text.slice(0, match.triggerStart) + text.slice(match.triggerEnd)).trimStart();
}

export function workText(draft: OmniDraft) {
  if (draft.target?.kind === 'split') return draft.target.text;
  return [draft.text.trim(), draft.target?.kind === 'excerpt' ? draft.target.text : ''].filter(Boolean).join('\n\n');
}

export function canUseForWork(row: ConversationCanonicalMessage) {
  return row.metadata?.canonicalMessageCommitted === true && row.status === 'complete'
    && (row.role === 'user' || row.role === 'assistant') && Boolean(row.text.trim());
}
