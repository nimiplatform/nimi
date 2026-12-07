import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { createSession, Session } from '@earendil-works/pi-durable';
import { NimiElectronLocalAppHostError, type NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { extractNimiErrorFields, isJsonObject } from '@nimiplatform/sdk/types';
import { logicalAgentModelId } from './body-symbiosis.js';
import { OutboxReceiptsDoc } from './durable-sqlite.js';
import type { PermissionMode, SessionStatus } from './harness.js';
import { isPermissionMode } from './harness-extensions.js';
import { buildReasoningOptions, nimiProvider, projectReasoningChoices } from './nimi-provider.js';

export const namespaceFile = 'harness-namespace.json';
export const sessionsFile = 'harness-sessions.json';
export const sessionActivityType = 'nimi.harness.session.v1';
export const DEFAULT_FIRST_SESSION_TITLE = 'First session';
export const DEFAULT_NEW_SESSION_TITLE = 'New session';
export const LOCALIZED_DEFAULT_SESSION_TITLES = new Set([
  DEFAULT_FIRST_SESSION_TITLE,
  DEFAULT_NEW_SESSION_TITLE,
  '首次会话',
  '新建会话',
]);
export const defaultInstructions = 'Help the user with their task. Use the provided tools for files, search, or commands when needed. Explain tool failures accurately.';

export type SessionTx = Parameters<Parameters<ReturnType<typeof createSession>['commit']>[0]>[0];
export type SessionReader = Pick<Session, 'commit' | 'snapshot'>;

export async function readSubmission(
  tx: SessionTx,
  conversationId: Parameters<SessionTx['submissionByRequest']>[0],
  requestId: string,
) {
  const direct = await tx.submissionByRequest(conversationId, requestId);
  if (direct) return direct;
  const receipts = await tx.doc(OutboxReceiptsDoc, conversationId);
  const receipt = Object.values(receipts.byRequestId).find((item) => item.localRequestId === requestId);
  return receipt ? tx.submissionByRequest(conversationId, receipt.requestId) : undefined;
}

export function sessionDatabase(folder: string, id: string): string {
  return join(folder, id === 'main' ? 'session.sqlite' : `session-${id}.sqlite`);
}

export type PendingMilestone = { ref: string; kind: 'initial_goal' | 'progress'; paths: string[] };

export function readPendingMilestones(value: unknown): PendingMilestone[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid stored milestone queue.');
  return value.map((item) => {
    if (!isJsonObject(item) || typeof item.ref !== 'string' || !item.ref
      || (item.kind !== 'initial_goal' && item.kind !== 'progress')
      || !Array.isArray(item.paths) || !item.paths.every((path) => typeof path === 'string')) {
      throw new Error('Invalid stored milestone.');
    }
    return { ref: item.ref, kind: item.kind, paths: item.paths as string[] };
  });
}

export type SessionRecord = {
  pendingMilestones?: PendingMilestone[];
  initialMilestoneQueued?: boolean;
  initialRequestId?: string;
  id: string;
  title: string;
  workSessionRef?: string;
  agentBinding?: string;
  agentHandle?: string;
  configRef?: string;
  creationKey?: string;
  workspaceDir?: string;
  pinned?: boolean;
  archived?: boolean;
  permissionMode?: PermissionMode;
  reasoningEffort?: string;
  updatedAt?: number;
};

export type SessionCatalog = { selected: string; sessions: SessionRecord[] };

export type SessionRuntimeMeta = {
  status: SessionStatus;
  hasPendingDecision: boolean;
  activeTool?: string;
};

export function isModelConflict(failure?: { reason: string; detail?: string }): boolean {
  return failure?.reason === 'model_error'
    && (failure.detail === 'ai-config-revision-conflict' || failure.detail === 'AI_CONFIG_REVISION_CONFLICT');
}

export async function removeIgnoreNotFound(targetPath: string, recursive = false): Promise<void> {
  try {
    await rm(targetPath, { recursive, force: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw error;
  }
}

export function workspaceLabelOf(workspaceDir?: string): string | undefined {
  if (!workspaceDir) return undefined;
  return basename(workspaceDir) || workspaceDir;
}

export function projectMilestone(item: PendingMilestone, title: string) {
  return {
    milestoneRef: item.ref,
    latestReceiptJson: JSON.stringify({ milestoneRef: item.ref }),
    milestoneKind: item.kind,
    topicSummary: title,
    deliverablePaths: item.paths,
  };
}

export async function resolveNamespace(
  storage: NimiElectronAppBusinessServices['storage'],
  signal: AbortSignal,
): Promise<string> {
  let value;
  try {
    ({ value } = await storage.readJson(namespaceFile));
  } catch (error) {
    if (!(error instanceof NimiElectronLocalAppHostError) || error.reasonCode !== 'not-found') throw error;
    signal.throwIfAborted();
    ({ value } = await storage.writeJson(namespaceFile, randomUUID()));
  }
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)) {
    throw new Error('Invalid Nimi Harness storage namespace.');
  }
  return value;
}

export async function loadSessionCatalog(
  storage: NimiElectronAppBusinessServices['storage'],
  signal: AbortSignal,
): Promise<SessionCatalog> {
  try {
    const document = (await storage.readJson(sessionsFile)).value;
    if (!isJsonObject(document)
      || typeof document.selected !== 'string' || !Array.isArray(document.sessions)) {
      throw new Error('Invalid Harness session catalog.');
    }
    const sessions = document.sessions.map((item: unknown): SessionRecord => {
      if (!isJsonObject(item) || typeof item.id !== 'string'
        || !/^(?:main|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(item.id)
        || typeof item.title !== 'string' || !item.title.trim()) throw new Error('Invalid Harness session catalog.');
      if (item.configRef !== undefined && (typeof item.configRef !== 'string' || !/^(main|[0-9a-f]{32})$/.test(item.configRef))) {
        throw new Error('Invalid stored configuration reference.');
      }
      const creationKey = item.creationKey;
      if (creationKey !== undefined && (typeof creationKey !== 'string' || !/^[0-9a-f]{64}$/.test(creationKey))) {
        throw new Error('Invalid stored session creation receipt.');
      }
      if (item.workspaceDir !== undefined && (typeof item.workspaceDir !== 'string' || !isAbsolute(item.workspaceDir) || /[\x00-\x1f]/u.test(item.workspaceDir))) {
        throw new Error('Invalid stored workspace directory.');
      }
      if (item.pinned !== undefined && typeof item.pinned !== 'boolean') throw new Error('Invalid stored pin state.');
      if (item.archived !== undefined && typeof item.archived !== 'boolean') throw new Error('Invalid stored archive state.');
      if (item.permissionMode !== undefined && !isPermissionMode(item.permissionMode)) throw new Error('Invalid stored permission mode.');
      if (item.reasoningEffort !== undefined && (typeof item.reasoningEffort !== 'string' || !item.reasoningEffort.trim() || item.reasoningEffort.length > 32)) {
        throw new Error('Invalid stored reasoning effort.');
      }
      if (item.updatedAt !== undefined && (typeof item.updatedAt !== 'number' || !Number.isSafeInteger(item.updatedAt) || item.updatedAt < 0)) {
        throw new Error('Invalid stored session timestamp.');
      }
      return {
        id: item.id,
        title: item.title,
        pendingMilestones: readPendingMilestones(item.pendingMilestones),
        initialMilestoneQueued: item.initialMilestoneQueued === true,
        ...(typeof item.initialRequestId === 'string' ? { initialRequestId: item.initialRequestId } : {}),
        ...(typeof item.workSessionRef === 'string' && item.workSessionRef.trim() ? { workSessionRef: item.workSessionRef.trim() } : {}),
        ...(typeof item.agentBinding === 'string' && item.agentBinding.trim() ? { agentBinding: item.agentBinding.trim() } : {}),
        ...(typeof item.agentHandle === 'string' && item.agentHandle.trim() ? { agentHandle: item.agentHandle.trim() } : {}),
        ...(item.configRef ? { configRef: item.configRef as string } : {}),
        ...(typeof creationKey === 'string' ? { creationKey } : {}),
        ...(typeof item.workspaceDir === 'string' ? { workspaceDir: item.workspaceDir } : {}),
        ...(typeof item.pinned === 'boolean' ? { pinned: item.pinned } : {}),
        ...(typeof item.archived === 'boolean' ? { archived: item.archived } : {}),
        ...(isPermissionMode(item.permissionMode) ? { permissionMode: item.permissionMode } : {}),
        ...(typeof item.reasoningEffort === 'string' ? { reasoningEffort: item.reasoningEffort } : {}),
        ...(typeof item.updatedAt === 'number' ? { updatedAt: item.updatedAt } : {}),
      };
    });
    if (new Set(sessions.map((item) => item.id)).size !== sessions.length || !sessions.some((item) => item.id === document.selected)) {
      throw new Error('Invalid Harness session selection.');
    }
    return { selected: document.selected, sessions };
  } catch (error) {
    if (!(error instanceof NimiElectronLocalAppHostError) || error.reasonCode !== 'not-found') throw error;
    const initialCatalog: SessionCatalog = { selected: 'main', sessions: [{ id: 'main', title: DEFAULT_FIRST_SESSION_TITLE }] };
    signal.throwIfAborted();
    await storage.writeJson(sessionsFile, initialCatalog);
    return initialCatalog;
  }
}

export async function readSessionModel(
  services: NimiElectronAppBusinessServices,
  signal: AbortSignal,
  configRef: string | undefined,
  getReasoningEffort: () => string | undefined,
  agentBinding?: string,
) {
  let config;
  try {
    config = await services.aiConfig.get(configRef ? { configRef } : { includeRecords: true });
  } catch (cause) {
    signal.throwIfAborted();
    const code = extractNimiErrorFields(cause).reasonCode;
    if (code === 'ai-config-not-found' || code === 'AI_CONFIG_NOT_FOUND') return undefined;
    throw cause;
  }
  signal.throwIfAborted();
  const selection = config.effectiveSelections.find((item) => item.capabilityContract === 'text.generate');
  const resource = selection?.resource;
  if (!config.record || selection?.state !== 'ready' || !resource) {
    return undefined;
  }
  let label: string;
  let features: readonly string[];
  switch (resource.oneofKind) {
    case 'local':
      label = resource.local.label;
      features = resource.local.configuredFeatures;
      break;
    case 'cloud':
      label = resource.cloud.target.label;
      features = resource.cloud.target.supportedFeatures;
      break;
    case 'external':
      label = resource.external.target.displayName;
      features = resource.external.target.supportedFeatures;
      break;
  }
  // v2.1 invariant: stable logical model ID prevents failNoModel when switching
  // a LocalAgent's underlying model in Nimi Home while preserving guard confirmation.
  const modelId = logicalAgentModelId(agentBinding ?? config.record.configRef);
  const guard = {
    configRef: config.record.configRef,
    expectedRevision: config.record.revision,
    ...(resource.oneofKind === 'local' && selection.localLoadoutRevision ? {
      expectedLocalLoadoutRef: resource.local.loadoutRef,
      expectedLocalLoadoutRevision: selection.localLoadoutRevision,
    } : {}),
  };
  const textProfile = selection.capabilityProfile?.detail?.oneofKind === 'text'
    ? selection.capabilityProfile.detail.text
    : undefined;
  const reasoningCapabilities = textProfile?.reasoning;
  const contextWindowTokens = selection.capabilityProfile?.contextWindowTokens;
  const provider = nimiProvider(
    services.ai,
    modelId,
    label,
    Boolean(reasoningCapabilities),
    features.includes('input.image'),
    contextWindowTokens,
    guard,
    () => buildReasoningOptions(reasoningCapabilities, getReasoningEffort()),
  );
  const confirmation = createHash('sha256').update(JSON.stringify([modelId, guard])).digest('hex');
  return {
    label,
    selection,
    modelId,
    provider,
    confirmation,
    configRef: config.record.configRef,
    revision: config.record.revision,
    localLoadoutRef: guard.expectedLocalLoadoutRef,
    localLoadoutRevision: guard.expectedLocalLoadoutRevision,
    reasoningChoices: projectReasoningChoices(reasoningCapabilities),
  };
}

export function selectionContextWindowTokens(
  selection: { readonly capabilityProfile?: { readonly contextWindowTokens?: number } } | undefined,
): number | undefined {
  return selection?.capabilityProfile?.contextWindowTokens;
}

export type ParsedBodyNewIntentPayload = {
  bodyInputText?: string;
  text?: string;
  title?: string;
  workspaceRoot?: string;
  permissionMode?: string;
  handoffBriefText?: string;
  handoffHistory?: { role: 'user' | 'assistant'; text: string }[];
  attachmentPaths?: string[];
};

export function parseBodyNewIntentPayload(payloadJson: string): ParsedBodyNewIntentPayload {
  try {
    const raw = JSON.parse(payloadJson || '{}') as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return {};
    const rawHistory = Array.isArray(raw.handoffHistory) ? raw.handoffHistory : [];
    const handoffHistory: { role: 'user' | 'assistant'; text: string }[] = [];
    for (const entry of rawHistory) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const role = rec.role === 'assistant' ? 'assistant' : rec.role === 'user' ? 'user' : undefined;
      const entryText = typeof rec.text === 'string' ? rec.text : typeof rec.content === 'string' ? rec.content : '';
      if (role && entryText.trim()) {
        handoffHistory.push({ role, text: entryText });
      }
    }
    const rawAttachments = Array.isArray(raw.attachmentPaths) ? raw.attachmentPaths : [];
    const attachmentPaths = rawAttachments.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    return {
      bodyInputText: typeof raw.bodyInputText === 'string' ? raw.bodyInputText : undefined,
      text: typeof raw.text === 'string' ? raw.text : undefined,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      workspaceRoot: typeof raw.workspaceRoot === 'string' ? raw.workspaceRoot : undefined,
      permissionMode: typeof raw.permissionMode === 'string' ? raw.permissionMode : undefined,
      handoffBriefText: typeof raw.handoffBriefText === 'string' ? raw.handoffBriefText : undefined,
      ...(handoffHistory.length > 0 ? { handoffHistory } : {}),
      ...(attachmentPaths.length > 0 ? { attachmentPaths } : {}),
    };
  } catch {
    // Keep empty payload if malformed; do not crash outbox loop.
    return {};
  }
}
