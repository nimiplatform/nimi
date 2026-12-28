import {
  LiveDoc, ROOT_CONVERSATION_ID,
  type CommitPublication, type EntryId, type LiveState, type SubmissionRecord, type Tx,
} from '@earendil-works/pi-durable';
import type { BodyProjectionInput } from './body-symbiosis.js';
import { OutboxReceiptsDoc, type OutboxReceiptsDocState } from './durable-sqlite.js';
import type { PermissionMode } from './harness.js';
import { textPreview } from './text-preview.js';

export type InstructionChange = {
  outboxId: string;
  instructionStatus: NonNullable<BodyProjectionInput['instructionStatus']>;
  answer?: EntryId;
};

function activeReceipts(receipts: OutboxReceiptsDocState, live: LiveState) {
  const inputs = live.run?.inputs;
  return inputs?.length ? Object.values(receipts.byRequestId).filter(
    receipt => inputs.some(id => id === receipt.submissionId),
  ) : [];
}

function turnPermission(receipts: OutboxReceiptsDocState, live: LiveState, saved: PermissionMode): PermissionMode {
  const modes = activeReceipts(receipts, live).map(item => item.remotePermission ?? item.localPermission);
  if (modes.includes('plan-readonly') || saved === 'plan-readonly') return 'plan-readonly';
  return modes.includes('strict') ? 'strict' : saved;
}

export async function readTurnAccess(tx: Tx, live: LiveState, saved: PermissionMode) {
  const receipts = await tx.doc(OutboxReceiptsDoc, ROOT_CONVERSATION_ID);
  return {
    mode: turnPermission(receipts, live, saved),
    remote: activeReceipts(receipts, live).some(item => item.remotePermission),
  };
}

function settlement(input: SubmissionRecord, outboxId: string): InstructionChange | undefined {
  if (input.type !== 'input') return;
  if (input.status === 'done') return { outboxId, instructionStatus: 'completed', answer: input.answer };
  if (input.status === 'unanswered') {
    return { outboxId, instructionStatus: input.reason === 'aborted' ? 'stopped' : 'failed' };
  }
}

const localRoot = String.raw`(?:\b[a-z]:[\\/]|\\\\|\bfile:\/|(?:\$HOME|%(?:USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|TEMP)%)[\\/]|(?<![\w./:])(?:~|\/(?:users|home|root|private|tmp|var|volumes|mnt|opt|etc|library|applications))\/)`;
// Keep quoted names intact. For bare paths, stop before the next path or sentence.
const quotedPath = new RegExp(String.raw`(["'\x60])${localRoot}[^\r\n]*?\1`, 'giu');
const barePath = /(?:[^\s"'`,;，。；]| (?![.~/\\]|\w:)){0,260}?\.[a-z]\w*(?=\.?(?:[\s"'`,;，。；]|$))|[^\s"'`,;，。；]*/u;
const localPath = new RegExp(localRoot + '(?:' + barePath.source + ')', 'giu');
// A directory with spaces can end at the sentence boundary without a file extension.
const spacedDirectory = new RegExp(localRoot +
  String.raw`[^\s"'\x60,;，。；]+ (?![.~/\\]|\d+\/\d+|\w+:)(?=[^\s"'\x60,;，。；]*[\\/])[^\r\n"'\x60,;，。；.]+(?=[,;，。；]|\.(?:\s|$)|$)`, 'gimu');
// Keep trailing prose outside the name, particularly for lowercase profiles.
const profileRoot = /(?<![\w./:])(?:[a-zA-Z]:[\\/][Uu]sers[\\/]|\/[Uu]sers\/)/u;
const titledName = /\p{Lu}[\p{L}'-]+(?: \p{Lu}[\p{L}'-]+){1,2}(?=\.?(?:[\s,;，。；]|$))/u;
const lowerName = /\p{Ll}[\p{L}'-]+(?: (?!(?:and|or|is|was)\b)\p{Ll}[\p{L}'-]+){1,2}(?=[,;，。；]|\.(?:\s|$)|$| (?:and|or|is|was)\b)/u;
const spacedProfile = new RegExp(profileRoot.source + '(?:' + titledName.source + '|' + lowerName.source + ')', 'gmu');
const keyBlock = /-----BEGIN [A-Z0-9 -]*KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 -]*KEY(?: BLOCK)?-----|$)/giu;
const traceback = /^[ \t]*Traceback .*(?:\r?\n[ \t]+.*)*(?:\r?\n[\w.]+:.*)?/gimu;
const diagnostic = /^[ \t]*(?:(?:\w*Error:.*\r?\n[ \t]*)?at[ \t]+\S.*:\d+|PS [^>\r\n]*>|\$ ).*/gimu;
const header = /(?:authorization|cookie)["']?\s*[:=][ \t]*(?:(?:basic|bearer)[ \t]+[^\s，。；]+|.*)/giu;
const credential = /\bbearer\s+[^\s，。；]+|\bsk-[\w-]{12,}[^\s，。；]*|\b(?:gh[pousr]_[a-z0-9]{36,}|github_pat_\w{22,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:rk|sk)_(?:live|test)_[a-z0-9]{16,})\b/giu;
const bareToken = /\b(?:eyJ[\w-]{6,}\.eyJ[\w-]{4,}\.[\w-]{3,}|AIza[\w-]{35}|xox[baprs]-[\w-]{12,})(?![\w-])/gu;
const urlCredentials = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/?#\s@]+@/giu;
const assignment = /(?:\b\w+_(?:secret_access_key|access_key_id|secret_key|api_key_(?:live|test)|token_v\d+)|github_pat|private_key|password|api[_ -]?key|secret|token|密码|密钥|令牌)["']?\s*[:：=]\s*(?:(["'`])(?:\\.|[^\\])*?(?:\1|$)|[^\s，。；]+)/gisu;
const tokenCount = /^token\s*:\s*\d+[\p{P}`]*$/iu;

/** Only the answer selected by this submission can accompany its private task result. */
export async function answerPreview(tx: Tx, answer: EntryId) {
  const message = (await tx.entry(answer))?.model?.at(-1);
  if (message?.role !== 'assistant' || message.stopReason !== 'stop' || message.content.some(part => part.type === 'toolCall')) return;
  const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim();
  if (!text) return;
  // Mask complete values before truncating, including credentials spanning multiple lines.
  const safe = text.replace(keyBlock, '[redacted]').replace(traceback, '[redacted]').replace(diagnostic, '[redacted]')
    .replace(header, '[redacted]').replace(credential, '[redacted]').replace(bareToken, '[redacted]')
    .replace(urlCredentials, '$1[redacted]@')
    .replace(assignment, value => tokenCount.test(value) ? value : '[redacted]')
    .replace(quotedPath, '[local-path]').replace(spacedDirectory, '[local-path]')
    .replace(spacedProfile, '[local-path]').replace(localPath, '[local-path]');
  return textPreview(safe, 4096).text;
}

/** A cold read never starts the scheduler or resumes an interrupted tool. */
export async function pendingInstructions(tx: Tx, restricted: boolean, activeStatus: 'running' | 'waiting_approval' | 'paused') {
  const receipts = await tx.doc(OutboxReceiptsDoc, ROOT_CONVERSATION_ID);
  const live = await tx.doc(LiveDoc, ROOT_CONVERSATION_ID);
  const waitingSlot = live.tools?.find(slot => slot.status === 'sleeping');
  // A durable run survives a shutdown. Only its current scheduler can be running it.
  const runStatus = live.run ? (waitingSlot ? 'waiting_approval' : activeStatus) : undefined;
  const updates: InstructionChange[] = [];
  for (const { requestId, outboxId, terminalReported } of Object.values(receipts.byRequestId)) {
    if (!outboxId || terminalReported) continue;
    const input = await tx.submissionByRequest(ROOT_CONVERSATION_ID, requestId);
    if (input?.type !== 'input') continue;
    const terminal = settlement(input, outboxId);
    if (terminal) updates.push(terminal);
    else if (input.status === 'queued') updates.push({ outboxId, instructionStatus: 'received' });
    else if (runStatus && live.run?.inputs.includes(input.id)) {
      updates.push({ outboxId, instructionStatus: runStatus });
    }
  }
  const instructions = await Promise.all(updates.map(async ({ answer, ...update }) => ({
    ...update,
    ...(answer !== undefined && !restricted ? { resultText: await answerPreview(tx, answer) } : {}),
  })));
  return {
    instructions,
    waitingTaskId: waitingSlot?.taskId,
    status: runStatus ?? (live.runFailure ? live.runFailure.reason === 'aborted' ? 'stopped' : 'error' : 'idle'),
  };
}

/** Consume the committed input and run together. A follow-up can start in the same
 * commit that answers its predecessor, without an intervening idle state. */
export function observeInstructions(
  receipts: OutboxReceiptsDocState, live: LiveState,
  notify: (update: InstructionChange) => void,
) {
  let waiting = Boolean(live.tools?.some(slot => slot.status === 'sleeping'));
  function updateWaiting(pendingFetch: boolean) {
    const next = pendingFetch || Boolean(live.tools?.some(slot => slot.status === 'sleeping'));
    if (waiting === next) return;
    waiting = next;
    for (const { outboxId } of activeReceipts(receipts, live)) {
      if (outboxId) notify({ outboxId, instructionStatus: next ? 'waiting_approval' : 'running' });
    }
  }
  return {
    permission: (saved: PermissionMode) => turnPermission(receipts, live, saved),
    resumed() {
      if (!waiting) {
        for (const { outboxId } of activeReceipts(receipts, live)) {
          if (outboxId) notify({ outboxId, instructionStatus: 'running' });
        }
      }
    },
    updateWaiting,
    advance({ changes }: CommitPublication, pendingFetch: boolean) {
      const prior = receipts;
      for (const change of changes) {
        if (change.type !== 'document' || change.kind !== 'change' || change.conversationId !== ROOT_CONVERSATION_ID) continue;
        if (change.record.kind === LiveDoc.definition.kind) live = change.value as LiveState;
        if (change.record.kind === OutboxReceiptsDoc.definition.kind) receipts = change.value as OutboxReceiptsDocState;
      }
      for (const change of changes) {
        if (change.type !== 'submission' || change.value.type !== 'input' || !change.value.requestId) continue;
        const input = change.value;
        const receipt = receipts.byRequestId[change.value.requestId];
        if (!receipt?.outboxId || receipt.submissionId !== input.id) continue;
        const { outboxId } = receipt;
        if (!prior.byRequestId[receipt.requestId]) notify({ outboxId, instructionStatus: 'received' });
        if (input.status === 'placed') notify({ outboxId, instructionStatus: 'running' });
        const terminal = settlement(input, outboxId);
        if (terminal) notify(terminal);
      }
      updateWaiting(pendingFetch);
    },
  };
}
