import type { AsyncLocalStorage } from 'node:async_hooks';
import type { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import {
  CompactionTask,
  DEFAULT_COMPACTION_POLICY,
  defineDoc,
  defineExtension,
  defineSignal,
  GenerationTask,
  type Harness,
  hook,
  type ToolRegistration,
  ToolTask,
} from '@earendil-works/pi-durable';
import { bool, obj, opt, str } from '@earendil-works/pi-schema';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import type { BodyStepMessage, HarnessBodySymbiosisClient } from './body-symbiosis.js';
import { hashOutboxPayload } from './durable-sqlite.js';
import type { PermissionMode } from './harness.js';
import { lookupIntegrationOperation } from './integration-tools.js';
import { canAllowToolForSession, sessionAllowlistKeyForTool } from './pending-decision.js';
import { needsCompaction } from './request-budget.js';
import { inspectWebFetchUrl } from './search-tools.js';
import { isControlPlanePath, isSensitivePath, resolveSafeWorkspacePath } from './security-policy.js';
import { isInsideWorkspace } from './workspace-files.js';

export const AUTO_READ_ONLY_TOOLS = new Set([
  'read',
  'glob',
  'grep',
  'find_nimi_reads',
  'find_nimi_integrations',
  'read_nimi_receipt',
]);

export const PLAN_BLOCKED_MUTATING_TOOLS = new Set([
  'write',
  'edit',
  'bash',
  'powershell',
  'open_attachment',
  'share_result_file',
]);

// Record the confirmed partner beside its durable model identity in one transaction.
export const SessionModel = defineDoc<{ confirmation?: string }>({
  kind: 'nimi.session-model',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({}),
  checkpointWhen: () => true,
});

export const decision = defineSignal({
  name: 'nimi-harness.tool-decision',
  version: 1,
  schema: obj({ allow: bool(), feedback: opt(str()) }),
});

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'strict' || value === 'workspace-edit' || value === 'plan-readonly';
}

export function permissionModeStrictness(mode: PermissionMode | undefined): number {
  if (mode === 'plan-readonly') return 3;
  if (mode === 'strict') return 2;
  if (mode === 'workspace-edit') return 1;
  return 3;
}

export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeJsonValue(val);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value ?? {}));
}

export type AuthorizedSideEffectGrant = {
  argsHash: string;
  callId: string;
  toolName: string;
  actionKind: string;
  targetPath?: string;
  leaseEpoch: number;
};

export type ApprovedInitialLocalPrivateFetch = {
  url: string;
  hostname: string;
  resolvedAddress?: string;
  category: 'loopback' | 'private-lan';
};

export type RawTranscriptMessage = {
  role: string;
  content: unknown;
  stopReason?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
};

export type ActiveContext = Awaited<ReturnType<import('@earendil-works/pi-durable').Conversation['context']>>;
export type InputResolver = (message: { timestamp: number; content: unknown }) => string | undefined;

export function createApprovalsExtension(options: {
  getPermissionMode: () => PermissionMode;
  getWorkspace: () => string;
  isExplicitDevWorkspace: () => boolean;
  sessionAllowlist: Set<string>;
  integration?: NimiElectronAppBusinessServices['integration'];
  getSymbiosis: () => HarnessBodySymbiosisClient | undefined;
  getWorkSessionRef: () => string;
  authorizedGrants: Map<string, AuthorizedSideEffectGrant>;
  approvedInitialLocalPrivateFetch: Map<string, ApprovedInitialLocalPrivateFetch>;
  activeTool: AsyncLocalStorage<string>;
  signal: AbortSignal;
}) {
  return defineExtension({
    name: 'nimi-harness.approvals',
    wraps: [
      ...['write', 'edit', process.platform === 'win32' ? 'powershell' : 'bash'].map((name) => ({
        kind: 'tool' as const,
        tool: name,
        wrap: (tool: ToolRegistration): ToolRegistration => ({
          ...tool,
          execute(args, api, ctx) {
            const grant = options.authorizedGrants.get(api.callId);
            if (!grant || grant.toolName !== name || grant.argsHash !== hashOutboxPayload(canonicalJsonStringify(args))) {
              throw new Error('Tool invocation differs from its authorized arguments.');
            }
            return options.activeTool.run(api.callId, () => tool.execute(args, api, ctx));
          },
        }),
      })),
      {
        kind: 'tool',
        tool: 'web_fetch',
        wrap: (tool: ToolRegistration): ToolRegistration => ({
          ...tool,
          execute(args, api, ctx) {
            return options.activeTool.run(api.callId, () => tool.execute(args, api, ctx));
          },
        }),
      },
    ],
    hooks: [hook(ToolTask, {
      async beforeTool(call, api, ctx) {
        const args = (call.arguments ?? {}) as Record<string, unknown>;
        const targetPath = typeof args.path === 'string' ? args.path : undefined;
        let normalizedTargetRel: string | undefined;

        if (call.name === 'open_attachment' && typeof args.id === 'string' && args.id.startsWith('picked-')) {
          return { block: 'Selected files are not incoming workspace attachments. For an authorized handoff, discover the operation with find_nimi_integrations and pass the selected IDs in attachmentIds.' };
        }

        // Gate 3: Sensitive path hard-deny across read/write/edit before any approval path.
        if (targetPath && (call.name === 'read' || call.name === 'write' || call.name === 'edit')) {
          try {
            const safe = resolveSafeWorkspacePath(options.getWorkspace(), targetPath);
            normalizedTargetRel = safe.relativePosix;
            if (isSensitivePath(safe.relativePosix, options.getWorkspace())) {
              return { block: `Blocked by Harness security policy: "${safe.relativePosix}" is a protected sensitive file.` };
            }
          } catch (error) {
            return { block: error instanceof Error ? error.message : 'Workspace path rejected by Harness security policy.' };
          }
        }

        // Cloud metadata & disallowed link-local/reserved destinations are unconditionally
        // blocked before any approval card is ever presented.
        if (call.name === 'web_fetch' && typeof args.url === 'string') {
          const fetchPreview = inspectWebFetchUrl(args.url);
          if (fetchPreview?.classification === 'blocked') {
            return { block: 'Fetching cloud metadata or disallowed link-local/reserved addresses is blocked (local or private metadata protection).' };
          }
        }

        if (AUTO_READ_ONLY_TOOLS.has(call.name)) return;

        const isFreeShell = call.name === 'bash' || call.name === 'powershell';
        const isControlPlane = Boolean(
          targetPath
          && (call.name === 'write' || call.name === 'edit')
          && (() => {
            try {
              const safe = resolveSafeWorkspacePath(options.getWorkspace(), targetPath);
              return isControlPlanePath(safe.relativePosix, options.getWorkspace());
            } catch {
              return true;
            }
          })(),
        );

        // Gate 4: Free Shell is ONLY permitted inside an explicitly bound dev workspace.
        if (isFreeShell && !options.isExplicitDevWorkspace()) {
          return { block: 'Blocked: Free Shell commands are only available in an explicitly bound development workspace.' };
        }

        const mode = options.getPermissionMode();
        let isWriteIntegration = false;
        if (call.name === 'invoke_nimi_integration') {
          const opInfo = await lookupIntegrationOperation(options.integration, args.targetRef, args.operation, options.signal);
          if (!opInfo) {
            return { block: 'Blocked fail-closed: unable to verify integration operation metadata or write/read effect.' };
          }
          isWriteIntegration = opInfo.effect === 'write';
          if (mode === 'plan-readonly' && isWriteIntegration) {
            return { block: `Blocked by Plan Read-Only mode: "${opInfo.operationDisplayName}" is a write integration operation. Switch permission mode to allow changes.` };
          }
        }
        const isOutboundNetwork = call.name === 'web_fetch';
        if (mode === 'plan-readonly' && (PLAN_BLOCKED_MUTATING_TOOLS.has(call.name) || isOutboundNetwork)) {
          return { block: `Blocked by Plan Read-Only mode: "${call.name}" modifies files, runs commands, or accesses external networks. Switch permission mode to allow changes.` };
        }

        // Gate 3: Control-plane files require initial user approval even under workspace-edit,
        // but once explicitly approved for the session they are remembered in sessionAllowlist.
        const autoApprovedByWorkspaceEdit = mode === 'workspace-edit'
          && !isControlPlane
          && (call.name === 'write' || call.name === 'edit')
          && typeof targetPath === 'string'
          && await isInsideWorkspace(options.getWorkspace(), targetPath);

        // Gate 4: Free Shell ALWAYS requires explicit allow_once (never sessionAllowlist).
        const allowlistKey = sessionAllowlistKeyForTool(call.name, isControlPlane);
        const autoApprovedBySession = canAllowToolForSession(mode, call.name, isControlPlane, isFreeShell)
          && options.sessionAllowlist.has(allowlistKey)
          && (!isControlPlane || (typeof targetPath === 'string' && await isInsideWorkspace(options.getWorkspace(), targetPath)));

        if (!autoApprovedByWorkspaceEdit && !autoApprovedBySession) {
          const answer = await api.readSignal(decision, 'decision', ctx);
          if (!answer) return { sleep: { signals: [decision.key('decision')] } };
          if (answer.kind === 'expired') return { block: 'The decision expired before approval.' };
          if (!answer.value.allow) {
            return {
              block: answer.value.feedback
                ? 'The user declined this proposal and requested changes:\n' + answer.value.feedback
                : 'The user declined this operation.',
            };
          }
        }

        // Synchronous fail-closed AuthorizeBodySideEffect fence before starting any high-risk side effect.
        // Runtime consumes each (workSessionRef, callId) once-only; we record a matching single-use
        // lease-epoch-bound in-memory execution grant ONLY for workspace env tools (never wildcard grants).
        if (PLAN_BLOCKED_MUTATING_TOOLS.has(call.name) || isWriteIntegration || isOutboundNetwork) {
          const activeSymbiosis = options.getSymbiosis();
          const actionKind = isFreeShell
            ? 'shell_exec'
            : isWriteIntegration
              ? 'integration_write'
              : isOutboundNetwork
                ? 'outbound_network'
                : 'file_write';
          if (!activeSymbiosis) {
            return { block: 'Harness cannot authorize this action while its Runtime connection is offline.' };
          }
          try {
            const leaseEpoch = activeSymbiosis.getLeaseEpoch();
            await activeSymbiosis.authorizeSideEffect({
              workSessionRef: options.getWorkSessionRef(),
              callId: call.id,
              toolName: call.name,
              actionKind,
              payloadHash: hashOutboxPayload(canonicalJsonStringify(call.arguments ?? {})),
            });
            if (isFreeShell || isWriteIntegration || normalizedTargetRel) {
              options.authorizedGrants.set(call.id, {
                callId: call.id,
                toolName: call.name,
                argsHash: hashOutboxPayload(canonicalJsonStringify(call.arguments ?? {})),
                actionKind,
                targetPath: normalizedTargetRel,
                leaseEpoch,
              });
            }
          } catch (error) {
            return { block: error instanceof Error ? error.message : 'Side effect authorization denied by Runtime.' };
          }
        }

        // Record single-use exact-destination grant ONLY for the direct localhost/private-LAN
        // URL the user just explicitly confirmed on the approval card. Any redirect, DNS rebind,
        // or destination/locality change re-prompts live inside authorizeLocalOrPrivateFetch.
        if (call.name === 'web_fetch' && typeof args.url === 'string') {
          const fetchPreview = inspectWebFetchUrl(args.url);
          if (fetchPreview && (fetchPreview.classification === 'loopback' || fetchPreview.classification === 'private-lan')) {
            options.approvedInitialLocalPrivateFetch.set(call.id, {
              url: fetchPreview.url,
              hostname: fetchPreview.hostname,
              ...(fetchPreview.resolvedAddress ? { resolvedAddress: fetchPreview.resolvedAddress } : {}),
              category: fetchPreview.classification,
            });
          }
        }
      },
      afterTool(call) {
        options.authorizedGrants.delete(call.id);
        options.approvedInitialLocalPrivateFetch.delete(call.id);
        return undefined;
      },
    })],
  });
}

export function toBodyStepWorkingMessage(msg: {
  role: string;
  content: unknown;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}): BodyStepMessage | undefined {
  if (msg.role === 'system') return undefined;
  if (msg.role === 'toolResult' || msg.role === 'tool') {
    return {
      role: 'tool',
      contentJson: JSON.stringify(msg.content),
      ...(msg.toolCallId ? { toolCallId: msg.toolCallId } : {}),
      ...(msg.toolName ? { toolName: msg.toolName } : {}),
      ...(msg.isError !== undefined ? { isError: Boolean(msg.isError) } : {}),
    };
  }
  return {
    role: msg.role === 'assistant' ? 'assistant' : 'user',
    contentJson: JSON.stringify(msg.content),
  };
}

export function createCompactionExtension(options: {
  readInputResolver(view: ActiveContext): Promise<InputResolver>;
  readContext: (id: Parameters<Harness['conversation']>[0], ctx: typeof context) => ReturnType<import('@earendil-works/pi-durable').Conversation['context']>;
  getWorkSessionRef: () => string;
  getAgentBinding: () => string;
  getAgentHandle: () => string;
  getSymbiosis: () => HarnessBodySymbiosisClient | undefined;
  onBudgetUpdated?: (budgetTokens: number) => void;
}) {
  return defineExtension({
    name: 'nimi-harness.runtime-compaction',
    hooks: [hook(CompactionTask, {
      async beforeCompact(compaction, api, ctx) {
        const activeSymbiosis = options.getSymbiosis();
        if (!activeSymbiosis || !activeSymbiosis.isReadyForProjections()) {
          // Never fall back to pi-durable's built-in system-prompt summarizer in symbiosis mode!
          return { kind: 'decline' as const };
        }
        const summarizedNonSystem: BodyStepMessage[] = [];
        for (const msg of compaction.messages) {
          const converted = toBodyStepWorkingMessage(msg as RawTranscriptMessage);
          if (converted) summarizedNonSystem.push(converted);
        }

        // Read pi-durable's own immutable model projection. This also supplies its
        // synthetic missing tool results and the edits visible at this boundary.
        const view = await options.readContext(api.conversationId, ctx);
        const cut = view.entries.findIndex((entry) => entry.id === compaction.firstKept);
        if (cut !== compaction.entries.length || compaction.entries.some((entry, i) => entry.id !== view.entries[i]?.id)) {
          return { kind: 'decline' as const };
        }
        const workingMessages = view.messages.flatMap((message) => {
          const converted = toBodyStepWorkingMessage(message as RawTranscriptMessage);
          return converted ? [converted] : [];
        });
        if (summarizedNonSystem.some((msg, i) => JSON.stringify(msg) !== JSON.stringify(workingMessages[i]))) {
          return { kind: 'decline' as const };
        }
        const resolveInput = await options.readInputResolver(view);
        let index = 0;
        for (const message of view.messages) {
          if (message.role === 'system') continue;
          if (message.role === 'user') {
            const id = resolveInput(message);
            if (id) workingMessages[index] = { ...workingMessages[index]!, outboxId: id };
          }
          index++;
        }
        const keptTailMessages = workingMessages.slice(summarizedNonSystem.length);
        const agentBinding = options.getAgentBinding();
        const result = await activeSymbiosis.executeCompactionWithRetries({
          agentHandle: options.getAgentHandle() || agentBinding,
          workSessionRef: options.getWorkSessionRef(),
          agentBinding,
          workingMessages,
          keptTailMessages,
        }, 2);
        if (result.effectiveContextBudgetTokens > 0) {
          options.onBudgetUpdated?.(result.effectiveContextBudgetTokens);
        }
        return { kind: 'summary' as const, summary: result.summary };
      },
    })],
  });
}

export const requestBudget = defineExtension({
  name: 'nimi-harness.request-budget',
  hooks: [hook(GenerationTask, {
    beforeRequest: ({ messages }) => needsCompaction(messages) ? { messages, compact: true } : undefined,
  })],
});

export function compactionSettings(tokens?: number) {
  const margin = tokens === undefined ? undefined : Math.floor(tokens / 4);
  return {
    keepRecentTokens: 0,
    // v2.1 invariant: ALWAYS disable background async compaction to eliminate
    // background queueing and isStale races; compaction runs synchronously via
    // CompactionTask beforeCompact hook.
    backgroundTokens: 0,
    ...(margin === undefined ? {} : {
      reserveTokens: Math.min(margin, DEFAULT_COMPACTION_POLICY.reserveTokens),
    }),
  };
}
