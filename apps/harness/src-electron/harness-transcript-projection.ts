import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { ToolCall } from '@earendil-works/pi-ai';
import {
  ROOT_CONVERSATION_ID,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import type { RemoteHistoryEntry, TranscriptEntry, TranscriptToolCall } from './harness.js';
import type { OutboxReceiptsDocState } from './durable-sqlite.js';
import type { SessionReader } from './harness-session-model.js';
import { HomeHistory } from './home-handoff.js';
import { textPreview } from './text-preview.js';
import { resultReference } from './workspace-files.js';

type StoredEntry = Parameters<typeof HomeHistory.is>[0] & {
  id: number;
  byTaskId?: number;
  model?: readonly {
    role: string;
    content: unknown;
    timestamp?: number;
    stopReason?: string;
    diagnostics?: readonly { type?: string; details?: Record<string, unknown> }[];
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
  }[];
};

type ToolFailureKind = 'invalid-arguments' | 'blocked' | 'interrupted' | 'other';

function extractUserText(content: unknown, filterEmpty: boolean): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = content.map((part: { type?: string; text?: string }) => (
    part.type === 'text' ? (part.text ?? '') : '[image]'
  ));
  return (filterEmpty ? parts.filter(Boolean) : parts).join('\n');
}

function classifyToolResultMessage(
  entry: Parameters<typeof ToolResultEntry.is>[0],
  message: {
    content: readonly { type?: string; text?: string }[];
    isError?: boolean;
  },
  filterEmpty: boolean,
): { text: string; toolFailure?: ToolFailureKind } {
  const diagnostics = ToolResultEntry.is(entry) ? entry.data?.diagnostics ?? [] : [];
  let toolFailure: ToolFailureKind | undefined;
  const textParts = message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '');
  let text = (filterEmpty ? textParts.filter(Boolean) : textParts).join('\n');
  if (message.isError) {
    if (diagnostics.some((item) => item.code === 'interrupted')) toolFailure = 'interrupted';
    else if (diagnostics.some((item) => item.severity === 'error' && item.code === 'invalid_arguments')) toolFailure = 'invalid-arguments';
    else if (diagnostics.some((item) => item.severity === 'error' && item.code === 'blocked')) toolFailure = 'blocked';
    else toolFailure = 'other';
    const errors = diagnostics.flatMap((item) => (
      item.severity === 'error' && typeof item.message === 'string' ? [item.message] : []
    ));
    if (errors.length) text = errors.join('\n');
  }
  return { text, toolFailure };
}

export async function readAllHistoryEntries(reader: SessionReader): Promise<RemoteHistoryEntry[]> {
  return reader.commit(async (tx) => {
    type ScanPage = Awaited<ReturnType<typeof tx.scanEntries>>;
    const rawEntries: Array<ScanPage['items'][number]> = [];
    let cursor: ScanPage['next'] = undefined;
    for (let page = 0; page < 20; page++) {
      const batch = await tx.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: 'ascending' }, 100, cursor);
      rawEntries.push(...batch.items);
      if (!batch.next) break;
      cursor = batch.next;
    }
    const flattened: RemoteHistoryEntry[] = [];
    for (const entry of rawEntries) {
      if (HomeHistory.is(entry)) {
        const homeMessages = entry.data?.messages ?? [];
        homeMessages.forEach((msg, idx) => {
          const preview = textPreview(msg.text, 8192);
          flattened.push({
            id: `${entry.id}:home:${idx}`,
            role: msg.role,
            text: preview.text,
            ...(preview.truncated ? { truncated: true } : {}),
          });
        });
        continue;
      }
      (entry.model ?? []).forEach((message, idx) => {
        if (message.role === 'system') return;
        if (message.role === 'user') {
          const raw = extractUserText(message.content, false);
          const preview = textPreview(raw, 8192);
          if (!preview.text) return;
          flattened.push({
            id: `${entry.id}:${idx}`,
            role: 'user',
            text: preview.text,
            ...(preview.truncated ? { truncated: true } : {}),
            ...(typeof message.timestamp === 'number' ? { timestamp: message.timestamp } : {}),
          });
          return;
        }
        if (message.role === 'assistant') {
          const raw = message.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n')
            .trim();
          if (!raw) return;
          const preview = textPreview(raw, 8192);
          flattened.push({
            id: `${entry.id}:${idx}`,
            role: 'assistant',
            text: preview.text,
            ...(preview.truncated ? { truncated: true } : {}),
            ...(typeof message.timestamp === 'number' ? { timestamp: message.timestamp } : {}),
          });
          return;
        }
        if (message.role === 'toolResult') {
          const { text: raw, toolFailure } = classifyToolResultMessage(entry, message, false);
          const preview = textPreview(raw || '(no output)', 4096);
          flattened.push({
            id: `${entry.id}:${idx}`,
            role: 'tool',
            text: preview.text,
            toolName: message.toolName,
            ...(toolFailure ? { toolFailure } : {}),
            ...(preview.truncated ? { truncated: true } : {}),
            ...(typeof message.timestamp === 'number' ? { timestamp: message.timestamp } : {}),
          });
        }
      });
    }
    return flattened;
  }, context);
}

type LiveSnapshotValue = Readonly<{
  readonly tools?: readonly {
    readonly callId: string;
    readonly status: string;
    readonly output?: string;
  }[];
  readonly runFailure?: Readonly<{
    readonly reason: string;
    readonly taskId?: number;
  }>;
}> | undefined;

export function issuedIntegrationCall(entries: readonly StoredEntry[], callId: string) {
  const calls = new Map<string, ToolCall>();
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (message.role === 'assistant' && Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === 'toolCall') calls.set(part.id, part);
        }
        continue;
      }
      if (!ToolResultEntry.is(entry) || message.role !== 'toolResult' || message.isError
        || !['invoke_nimi_integration', 'read_nimi_integration'].includes(message.toolName ?? '')) continue;
      const call = calls.get(message.toolCallId ?? '');
      if (!call || call.name !== message.toolName) continue;
      const content = message.content;
      if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') continue;
      try {
        if (JSON.parse(content[0].text)?.callId !== callId) continue;
      } catch { continue; }
      const { targetRef, operation } = call.arguments;
      if (typeof targetRef === 'string' && typeof operation === 'string') return { targetRef, operation };
    }
  }
}

export function projectSessionTranscriptEntries(input: {
  readonly rawEntries: readonly StoredEntry[];
  readonly receipts?: OutboxReceiptsDocState;
  readonly live: LiveSnapshotValue;
  readonly waitingFetchCallIds: ReadonlySet<string>;
  readonly currentWorkspace: string;
}): {
  entries: TranscriptEntry[];
  activeCalls: Map<string, ToolCall>;
  failureReasonCode?: string;
  workspaceRevision?: number;
} {
  const { rawEntries, live, waitingFetchCallIds, currentWorkspace } = input;
  const activeCalls = new Map<string, ToolCall>();
  const toolCallNodes = new Map<string, TranscriptToolCall>();
  const liveSlotByCallId = new Map((live?.tools ?? []).map((slot) => [slot.callId, slot]));
  let failureReasonCode: string | undefined;
  let workspaceRevision: number | undefined;
  const entries: TranscriptEntry[] = [];

  for (const entry of rawEntries) {
    if (HomeHistory.is(entry)) {
      (entry.data?.messages ?? []).forEach((message, idx) => {
        entries.push({ id: `${entry.id}:home:${idx}`, role: message.role as string, text: message.text, fromHome: true });
      });
      continue;
    }
    (entry.model ?? []).forEach((message, msgIdx) => {
      if (message.role === 'system') return;
      const entryId = `${entry.id}:${msgIdx}`;
      if (message.role === 'user') {
        const receipt = entry.kind === 'nimi.body-input' && typeof entry.data === 'string'
          ? input.receipts?.byRequestId[entry.data] : undefined;
        const text = receipt?.displayText ?? extractUserText(message.content, true);
        if (text || receipt?.workAttachments) entries.push({
          id: entryId, role: 'user', text, timestamp: message.timestamp,
          ...(receipt?.workAttachments ? { workAttachments: receipt.workAttachments } : {}),
        });
        return;
      }
      if (message.role === 'assistant') {
        if (live?.runFailure?.reason === 'model_error' && entry.byTaskId === live.runFailure.taskId && message.stopReason === 'error') {
          const code = message.diagnostics?.find((item) => item.type === 'nimi.execution-error')?.details?.reasonCode;
          failureReasonCode = typeof code === 'string' ? code : undefined;
        }
        const textParts: string[] = [];
        const thinkingParts: string[] = [];
        let hasRedactedThinking = false;
        const calls: TranscriptToolCall[] = [];
        const contentParts = Array.isArray(message.content) ? message.content : [];
        for (const part of contentParts as Array<
          | { type: 'text'; text?: string }
          | { type: 'thinking'; thinking?: string; redacted?: boolean }
          | ToolCall
        >) {
          if (part.type === 'text' && part.text) {
            textParts.push(part.text);
          } else if (part.type === 'thinking') {
            if (part.thinking) thinkingParts.push(part.thinking);
            if (part.redacted) hasRedactedThinking = true;
          } else if (part.type === 'toolCall') {
            activeCalls.set(part.id, part);
            const slot = liveSlotByCallId.get(part.id);
            const status: TranscriptToolCall['status'] = slot?.status === 'sleeping' || waitingFetchCallIds.has(part.id)
              ? 'waiting'
              : slot && slot.status !== 'done'
                ? 'running'
                : 'done';
            const node: TranscriptToolCall = {
              id: part.id,
              name: part.name,
              args: (part.arguments ?? {}) as Record<string, unknown>,
              status,
              ...(part.name === 'read_work_attachment' ? {
                attachmentSource: typeof part.arguments.displayName === 'string' ? part.arguments.displayName
                  : Object.values(input.receipts?.byRequestId ?? {}).flatMap(receipt => receipt.workAttachments ?? [])
                    .find(file => file.artifactId === part.arguments.artifactId)?.displayName,
              } : {}),
              ...(slot?.output ? { output: slot.output } : {}),
            };
            toolCallNodes.set(part.id, node);
            calls.push(node);
          }
        }
        const text = textParts.join('\n');
        const thinking = thinkingParts.join('\n').trim() || undefined;
        if (text || thinking || hasRedactedThinking || calls.length > 0) {
          entries.push({
            id: entryId,
            role: 'assistant',
            text,
            ...(thinking ? { thinking } : {}),
            ...(hasRedactedThinking ? { hasRedactedThinking: true } : {}),
            ...(calls.length ? { toolCalls: calls } : {}),
            timestamp: message.timestamp,
          });
        }
        return;
      }
      if (message.role === 'toolResult') {
        workspaceRevision = entry.id;
        const toolCallId = message.toolCallId ?? '';
        const call = activeCalls.get(toolCallId);
        activeCalls.delete(toolCallId);
        const { text, toolFailure } = classifyToolResultMessage(
          entry,
          {
            content: Array.isArray(message.content) ? message.content as readonly { type?: string; text?: string }[] : [],
            isError: message.isError,
          },
          true,
        );
        const changedFile = call?.name === 'write' || call?.name === 'edit';
        const fileRef = call?.name === message.toolName
          && ((changedFile && (!message.isError || toolFailure === 'interrupted')) || (call.name === 'read' && !message.isError))
          ? resultReference(currentWorkspace, call.arguments.path)
          : undefined;
        const linked = toolCallNodes.get(toolCallId);
        if (linked) {
          linked.status = message.isError ? 'error' : 'done';
          if (!message.isError && linked.name===message.toolName &&
              (linked.name==='invoke_nimi_integration' || linked.name==='read_nimi_receipt')) {
            // A model message or a clipped display preview cannot supply a file.
            try {
              const result = JSON.parse(text);
              if (result?.status==='completed' && !result.errorCode &&
                  typeof result.attachmentId==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(result.attachmentId)) {
                linked.attachmentId=result.attachmentId;
                // Keep the delivered source name even if an app is later renamed or goes offline.
                if (typeof result.attachmentSource === 'string' && result.attachmentSource.length <= 512) {
                  linked.attachmentSource = result.attachmentSource;
                }
              }
            } catch { /* A plain-text tool response has no delivered attachment. */ }
          }
          linked.output = textPreview(text, 8192).text;
          if (fileRef) linked.fileRef = fileRef;
          if (toolFailure) linked.toolFailure = toolFailure;
        }
        entries.push({
          id: entryId,
          role: 'toolResult',
          text,
          toolCallId,
          toolName: message.toolName,
          toolFailure,
          ...(fileRef ? { fileRef } : {}),
          timestamp: message.timestamp,
        });
      }
    });
  }

  return {
    entries,
    activeCalls,
    failureReasonCode,
    workspaceRevision,
  };
}

export function formatSessionMarkdown(input: {
  readonly id: string;
  readonly title: string;
  readonly workspace: string;
  readonly entries: readonly Pick<TranscriptEntry, 'role' | 'text' | 'toolName' | 'toolFailure'>[];
}): string {
  const lines: string[] = [
    `# ${input.title}`,
    '',
    `- **Session ID**: \`${input.id}\``,
    `- **Workspace**: \`${input.workspace}\``,
    `- **Exported**: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];
  for (const entry of input.entries) {
    if (entry.role === 'user') {
      lines.push('## User', '', entry.text, '');
    } else if (entry.role === 'assistant') {
      lines.push('## Assistant', '', entry.text, '');
    } else if (entry.role === 'tool' || entry.role === 'toolResult') {
      const label = entry.toolName ? `Tool: \`${entry.toolName}\`` : 'Tool result';
      const status = entry.toolFailure ? ` (${entry.toolFailure})` : '';
      lines.push(`### ${label}${status}`, '', '```', entry.text, '```', '');
    }
  }
  return lines.join('\n');
}
