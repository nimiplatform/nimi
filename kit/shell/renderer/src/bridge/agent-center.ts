import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { BridgeError, invokeChecked } from './invoke.js';
import { assertRecord, parseRequiredString } from './types.js';

export type AgentCenterShellAvatarContentFormat = 'live2d' | 'vrm' | 'vrma' | 'glb';

export interface AgentCenterAvatarAssetImportPayload {
  readonly contentFormat: AgentCenterShellAvatarContentFormat;
}

export interface AgentCenterAvatarAssetImportResult {
  readonly role: 'avatar' | 'motion';
  readonly fileName: string;
  readonly mediaType: string;
  readonly content: Uint8Array;
  readonly sha256: string;
  readonly custodyRef: string;
  readonly contentFormat: AgentCenterShellAvatarContentFormat;
}

export type AgentCenterBackgroundImportPayload = Readonly<Record<never, never>>;

export interface AgentCenterBackgroundImportResult {
  readonly role: 'background';
  readonly fileName: string;
  readonly mediaType: string;
  readonly content: Uint8Array;
  readonly sha256: string;
  readonly custodyRef: string;
}

export type AgentCenterResourcePackImportPayload = Readonly<Record<never, never>>;

export type AgentCenterResourcePackOpenConversationPayload = Readonly<{
  conversationAnchorId: string;
}>;

export type AgentCenterResourcePackOpenConversationResult = Readonly<
  | { status: 'ready'; reasonCode: 'resource-pack-placement-ready' }
  | {
      status: 'unavailable';
      reasonCode: 'target-app-unavailable' | 'operation-unavailable';
      actionHint: 'open_conversation_app_and_retry' | 'retry_resource_pack_placement';
    }
  | {
      status: 'failed';
      reasonCode: 'launch-failed' | 'destination-not-ready' | 'destination-session-failed' | 'agent-resolution-failed';
      actionHint: 'retry_resource_pack_placement';
    }
>;

export interface AgentCenterResourcePackImportResult {
  readonly role: 'resource-pack';
  readonly fileName: string;
  readonly mediaType: 'application/vnd.nimi.resource-pack+zip';
  readonly content: Uint8Array;
  readonly sha256: string;
  readonly custodyRef: string;
}

/** Host Control Plane bridge: selection plus temporary material custody only. */
export interface AgentCenterShellBridge {
  readonly pickAvatarAssetMaterial: (
    contentFormat: AgentCenterShellAvatarContentFormat,
  ) => Promise<AgentCenterAvatarAssetImportResult | null>;
  readonly pickBackgroundAssetMaterial: () => Promise<AgentCenterBackgroundImportResult | null>;
  readonly pickResourcePackMaterial: () => Promise<AgentCenterResourcePackImportResult | null>;
  readonly openResourcePackInConversation: (
    conversationAnchorId: string,
  ) => Promise<AgentCenterResourcePackOpenConversationResult>;
}

export async function importAgentCenterAvatarAsset(
  payload: AgentCenterAvatarAssetImportPayload,
): Promise<AgentCenterAvatarAssetImportResult | null> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['agent-center.avatarAssetImport'];
  const canonical = exactPayload(payload, {
    contentFormat: requireAvatarContentFormat(payload.contentFormat, command),
  }, command);
  return invokeChecked(command, { payload: canonical }, (value) => (
    value === null ? null : parseAvatarAssetImportResult(value, command)
  ));
}

export async function importAgentCenterBackground(
  payload: AgentCenterBackgroundImportPayload = {},
): Promise<AgentCenterBackgroundImportResult | null> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['agent-center.backgroundImport'];
  const canonical = exactPayload(payload, {}, command);
  return invokeChecked(command, { payload: canonical }, (value) => (
    value === null ? null : parseBackgroundImportResult(value, command)
  ));
}

export async function importAgentCenterResourcePack(
  payload: AgentCenterResourcePackImportPayload = {},
): Promise<AgentCenterResourcePackImportResult | null> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['agent-center.resourcePackImport'];
  const canonical = exactPayload(payload, {}, command);
  return invokeChecked(command, { payload: canonical }, (value) => (
    value === null ? null : parseResourcePackImportResult(value, command)
  ));
}

export async function openAgentCenterResourcePackInConversation(
  payload: AgentCenterResourcePackOpenConversationPayload,
): Promise<AgentCenterResourcePackOpenConversationResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['agent-center.resourcePackOpenConversation'];
  const canonical = exactPayload(payload, {
    conversationAnchorId: parseRequiredString(payload.conversationAnchorId, 'conversationAnchorId', command),
  }, command);
  return invokeChecked(command, { payload: canonical }, (value) => (
    parseResourcePackOpenConversationResult(value, command)
  ));
}

export function createAgentCenterShellBridge(): AgentCenterShellBridge {
  return {
    async pickAvatarAssetMaterial(contentFormat) {
      return importAgentCenterAvatarAsset({ contentFormat });
    },
    async pickBackgroundAssetMaterial() {
      return importAgentCenterBackground();
    },
    async pickResourcePackMaterial() {
      return importAgentCenterResourcePack();
    },
    async openResourcePackInConversation(conversationAnchorId) {
      return openAgentCenterResourcePackInConversation({ conversationAnchorId });
    },
  };
}

function parseResourcePackOpenConversationResult(
  value: unknown,
  command: string,
): AgentCenterResourcePackOpenConversationResult {
  const record = assertRecord(value, `${command} returned invalid payload`);
  if (record.status === 'ready') {
    assertExactResultKeys(record, ['status', 'reasonCode'], command);
    if (record.reasonCode !== 'resource-pack-placement-ready') {
      throw new Error(`${command}: ready reasonCode is invalid`);
    }
    return { status: 'ready', reasonCode: 'resource-pack-placement-ready' };
  }
  assertExactResultKeys(record, ['status', 'reasonCode', 'actionHint'], command);
  if (record.status === 'unavailable'
    && (record.reasonCode === 'target-app-unavailable' || record.reasonCode === 'operation-unavailable')
    && (record.actionHint === 'open_conversation_app_and_retry' || record.actionHint === 'retry_resource_pack_placement')) {
    return {
      status: 'unavailable',
      reasonCode: record.reasonCode,
      actionHint: record.actionHint,
    };
  }
  if (record.status === 'failed'
    && (record.reasonCode === 'launch-failed'
      || record.reasonCode === 'destination-not-ready'
      || record.reasonCode === 'destination-session-failed'
      || record.reasonCode === 'agent-resolution-failed')
    && record.actionHint === 'retry_resource_pack_placement') {
    return {
      status: 'failed',
      reasonCode: record.reasonCode,
      actionHint: 'retry_resource_pack_placement',
    };
  }
  throw new Error(`${command}: Resource Pack placement result is invalid`);
}

function exactPayload<T extends object>(raw: unknown, canonical: T, command: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalidRendererPayload(command, 'payload must be an object');
  }
  const actualKeys = Object.keys(raw).sort();
  const expectedKeys = Object.keys(canonical).sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    throw invalidRendererPayload(command, `payload keys must be exactly: ${expectedKeys.join(', ')}`);
  }
  return { ...canonical } as Record<string, unknown>;
}

function requireAvatarContentFormat(value: unknown, command: string): AgentCenterShellAvatarContentFormat {
  if (value !== 'live2d' && value !== 'vrm' && value !== 'vrma' && value !== 'glb') {
    throw invalidRendererPayload(command, 'contentFormat must be live2d, vrm, glb or vrma');
  }
  return value;
}

function parseAvatarAssetImportResult(value: unknown, command: string): AgentCenterAvatarAssetImportResult {
  const record = assertRecord(value, `${command} returned invalid payload`);
  assertExactResultKeys(record, ['role', 'fileName', 'mediaType', 'content', 'sha256', 'custodyRef', 'contentFormat'], command);
  const role = record.contentFormat === 'vrma' ? 'motion' : 'avatar';
  if (record.role !== role) throw new Error(`${command}: material role mismatch`);
  const contentFormat = requireAvatarContentFormat(record.contentFormat, command);
  const mediaType = parseRequiredString(record.mediaType, 'mediaType', command);
  if ((contentFormat === 'live2d' && mediaType !== 'application/zip')
    || (contentFormat !== 'live2d' && mediaType !== 'model/gltf-binary')) {
    throw new Error(`${command}: mediaType does not match contentFormat`);
  }
  return {
    role,
    fileName: parseRequiredString(record.fileName, 'fileName', command),
    mediaType,
    content: parseMaterialBytes(record.content, command),
    sha256: parseSha256(record.sha256, command),
    custodyRef: parseOpaqueRef(record.custodyRef, 'custodyRef', command),
    contentFormat,
  };
}

function parseBackgroundImportResult(value: unknown, command: string): AgentCenterBackgroundImportResult {
  const record = assertRecord(value, `${command} returned invalid payload`);
  assertExactResultKeys(record, ['role', 'fileName', 'mediaType', 'content', 'sha256', 'custodyRef'], command);
  if (record.role !== 'background') throw new Error(`${command}: role must be background`);
  const mediaType = parseRequiredString(record.mediaType, 'mediaType', command);
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) {
    throw new Error(`${command}: mediaType is not an admitted background image type`);
  }
  return {
    role: 'background',
    fileName: parseRequiredString(record.fileName, 'fileName', command),
    mediaType,
    content: parseMaterialBytes(record.content, command),
    sha256: parseSha256(record.sha256, command),
    custodyRef: parseOpaqueRef(record.custodyRef, 'custodyRef', command),
  };
}

function parseResourcePackImportResult(value: unknown, command: string): AgentCenterResourcePackImportResult {
  const record = assertRecord(value, `${command} returned invalid payload`);
  assertExactResultKeys(record, ['role', 'fileName', 'mediaType', 'content', 'sha256', 'custodyRef'], command);
  if (record.role !== 'resource-pack') throw new Error(`${command}: role must be resource-pack`);
  if (record.mediaType !== 'application/vnd.nimi.resource-pack+zip') {
    throw new Error(`${command}: mediaType must be application/vnd.nimi.resource-pack+zip`);
  }
  const fileName = parseRequiredString(record.fileName, 'fileName', command);
  if (!fileName.toLowerCase().endsWith('.nimipack')) {
    throw new Error(`${command}: fileName must use the .nimipack extension`);
  }
  return {
    role: 'resource-pack',
    fileName,
    mediaType: 'application/vnd.nimi.resource-pack+zip',
    content: parseMaterialBytes(record.content, command),
    sha256: parseSha256(record.sha256, command),
    custodyRef: parseOpaqueRef(record.custodyRef, 'custodyRef', command),
  };
}

function parseMaterialBytes(value: unknown, command: string): Uint8Array {
  if (value instanceof Uint8Array && value.byteLength > 0) return Uint8Array.from(value);
  if (Array.isArray(value) && value.length > 0
    && value.every((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 255)) {
    return Uint8Array.from(value as number[]);
  }
  throw new Error(`${command}: content must be non-empty bytes`);
}

function parseSha256(value: unknown, command: string): string {
  const sha256 = parseRequiredString(value, 'sha256', command);
  if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new Error(`${command}: sha256 is invalid`);
  return sha256;
}

function parseOpaqueRef(value: unknown, fieldName: string, command: string): string {
  const ref = parseRequiredString(value, fieldName, command);
  if (/^(?:file:|data:)/u.test(ref) || /^[A-Za-z]:[\\/]/u.test(ref) || ref.startsWith('/') || ref.startsWith('\\\\')) {
    throw new Error(`${command}: ${fieldName} must be an opaque managed ref`);
  }
  return ref;
}

function assertExactResultKeys(
  record: Readonly<Record<string, unknown>>,
  expected: readonly string[],
  command: string,
): void {
  const actual = Object.keys(record).sort();
  const canonical = [...expected].sort();
  if (actual.length !== canonical.length || actual.some((key, index) => key !== canonical[index])) {
    throw new Error(`${command}: result keys must be exactly ${canonical.join(', ')}`);
  }
}

function invalidRendererPayload(command: string, cause: string): BridgeError {
  return new BridgeError(`${command}: ${cause}`, command, {
    code: 'invalid-payload',
    reasonCode: 'renderer-agent-center-payload-invalid',
    actionHint: 'provide_valid_agent_center_payload',
    source: 'renderer',
    details: { command, cause },
  });
}
