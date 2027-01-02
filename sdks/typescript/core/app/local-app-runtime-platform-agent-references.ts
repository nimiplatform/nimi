import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';
import type {
  ListLocalAppAgentReferencesRequest,
  ListLocalAppAgentReferencesResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/agent_service.js';
import {
  asRecord,
  assertExactProjectionKeys,
  localAppProjectionError,
  projectionText,
} from './local-app-runtime-platform-validation.js';

export type NimiLocalAppAgentReference = {
  readonly agentHandle: NimiLocalAppAgentHandle;
  readonly agentBinding: string;
  /** Account-scoped display correlation for App Activity filtering; never an Agent selector. */
  readonly activityAgentRef: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
};

export type NimiLocalAppAgentReferencesShell = {
  readonly listReferences: () => Promise<unknown>;
};

export type NimiLocalAppAgentReferencesClient = {
  readonly listReferences: () => Promise<readonly NimiLocalAppAgentReference[]>;
};

export type NimiLocalAppAgentReferencesRuntime = {
  readonly listLocalAppAgentReferences: (
    request: ListLocalAppAgentReferencesRequest,
  ) => Promise<ListLocalAppAgentReferencesResponse>;
};

export function createNimiLocalAppAgentReferencesClient(
  shell: NimiLocalAppAgentReferencesShell,
): NimiLocalAppAgentReferencesClient {
  return Object.freeze({
    listReferences: async () => {
      const value = await shell.listReferences();
      if (!Array.isArray(value)) localAppProjectionError('Agent reference list');
      const handles = new Set<string>();
      return Object.freeze(value.map((entry) => {
        const record = asRecord(entry);
        assertExactProjectionKeys(record, ['agentHandle', 'agentBinding', 'activityAgentRef', 'displayName', 'avatarUrl'], 'Agent reference');
        const activityAgentRef = projectionText(record.activityAgentRef, 'Agent activity reference');
        if (!/^agr_[A-Za-z0-9_-]{1,60}$/u.test(activityAgentRef)) localAppProjectionError('Agent activity reference');
        const agentBinding = projectionText(record.agentBinding, 'Agent reference agentBinding');
        if (!/^agent_binding_[A-Za-z0-9_-]{43}$/u.test(agentBinding)) localAppProjectionError('Agent reference agentBinding');
        const agentHandle = projectionText(record.agentHandle, 'Agent reference agentHandle');
        if (!/^agent_ref_[A-Za-z0-9_-]{43}$/u.test(agentHandle) || handles.has(agentHandle)) {
          localAppProjectionError('Agent reference agentHandle');
        }
        handles.add(agentHandle);
        const displayName = boundedDisplayName(record.displayName);
        const avatarUrl = record.avatarUrl;
        if (avatarUrl !== null && !isNimiLocalAppAgentAvatarUrl(avatarUrl)) {
          localAppProjectionError('Agent reference avatarUrl');
        }
        return Object.freeze({
          agentHandle: agentHandle as NimiLocalAppAgentHandle,
          agentBinding,
          activityAgentRef,
          displayName,
          avatarUrl: avatarUrl as string | null,
        });
      }));
    },
  });
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r185
export function createNimiLocalAppAgentReferencesRuntimeClient(
  runtime: NimiLocalAppAgentReferencesRuntime,
): NimiLocalAppAgentReferencesClient {
  return createNimiLocalAppAgentReferencesClient({
    listReferences: async () => {
      const response = await runtime.listLocalAppAgentReferences({});
      return response.references.map((reference) => ({
        agentHandle: reference.agentHandle,
        agentBinding: reference.agentBinding,
        activityAgentRef: reference.activityAgentRef,
        displayName: reference.displayName,
        avatarUrl: reference.avatarUrl ?? null,
      }));
    },
  });
}

function boundedDisplayName(value: unknown): string {
  if (typeof value !== 'string' || !value || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    localAppProjectionError('Agent reference displayName');
  }
  return value;
}

export function safeAgentAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > 2048 || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) return false;
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.replace(/\.+$/u, '');
    return parsed.protocol === 'https:'
      && parsed.username === ''
      && parsed.password === ''
      && parsed.search === ''
      && parsed.hash === ''
      && (parsed.port === '' || parsed.port === '443')
      && host !== 'localhost'
      && !host.endsWith('.localhost')
      && !host.endsWith('.local')
      && !host.endsWith('.internal')
      && !/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(host)
      && !host.includes(':');
  } catch {
    return false;
  }
}


// Local display bytes never authorize a remote URL or an original voice reference.
export function isPartnerRendition(value: unknown, kind: 'image' | 'preview'): value is string {
  if (typeof value !== 'string' || value.length > 12 * 1024 * 1024) return false;
  const prefix = kind === 'preview' ? /^data:audio\/mpeg;base64,/u : /^data:image\/(?:webp|jpeg|png);base64,/u;
  const header = value.match(prefix)?.[0];
  if (!header) return false;
  const payload = value.slice(header.length);
  return payload.length > 0 && payload.length % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/u.test(payload);
}

export function isNimiLocalAppAgentAvatarUrl(value: unknown): value is string {
  return isPartnerRendition(value, 'image') || safeAgentAvatarUrl(value);
}
