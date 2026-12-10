import { NIMI_PRESENTATION_ASSET_MAX_BYTES } from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { NimiElectronShellHostError } from './types.js';

export type AvatarBackendKind = 'live2d' | 'vrm';

export const MAX_AVATAR_ASSET_BYTES = 524_288_000;
export const MAX_AVATAR_ASSET_FILE_BYTES = 104_857_600;
export const MAX_AVATAR_ASSET_FILE_COUNT = 2_048;
export const MAX_BACKGROUND_BYTES = NIMI_PRESENTATION_ASSET_MAX_BYTES.background;
export const MAX_BACKGROUND_PIXELS = 8_192;
export const MAX_RESOURCE_PACK_BYTES = NIMI_PRESENTATION_ASSET_MAX_BYTES['resource-pack'];

export type AgentCenterDispatchCommand =
  typeof NIMI_STANDARD_SHELL_COMMANDS[keyof Pick<typeof NIMI_STANDARD_SHELL_COMMANDS,
    | 'agent-center.avatarAssetImport'
    | 'agent-center.backgroundImport'
    | 'agent-center.resourcePackImport'
    | 'agent-center.resourcePackOpenConversation'
  >];

export function parseElectronAgentCenterPayload(
  command: AgentCenterDispatchCommand,
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalidPayload(command, 'payload must be an object');
  }
  if (command === NIMI_STANDARD_SHELL_COMMANDS['agent-center.avatarAssetImport']) {
    return exactPayload(payload, {
      backendKind: parseBackendKind(payload.backendKind, command),
    }, command);
  }
  if (command === NIMI_STANDARD_SHELL_COMMANDS['agent-center.backgroundImport']) {
    return exactPayload(payload, {}, command);
  }
  if (command === NIMI_STANDARD_SHELL_COMMANDS['agent-center.resourcePackImport']) {
    return exactPayload(payload, {}, command);
  }
  if (command === NIMI_STANDARD_SHELL_COMMANDS['agent-center.resourcePackOpenConversation']) {
    const rawAnchor = payload.conversationAnchorId;
    const conversationAnchorId = typeof rawAnchor === 'string' ? rawAnchor.trim() : '';
    if (!conversationAnchorId || conversationAnchorId !== rawAnchor
      || conversationAnchorId.length > 256 || /[\u0000-\u001f\u007f]/u.test(conversationAnchorId)) {
      throw invalidPayload(command, 'conversationAnchorId is invalid');
    }
    return exactPayload(payload, { conversationAnchorId }, command);
  }
  throw invalidPayload(command, 'Agent Center command is not admitted');
}

function exactPayload(
  raw: Readonly<Record<string, unknown>>,
  canonical: Readonly<Record<string, unknown>>,
  command: string,
): Readonly<Record<string, unknown>> {
  const actualKeys = Object.keys(raw).sort();
  const expectedKeys = Object.keys(canonical).sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    throw invalidPayload(command, `payload keys must be exactly: ${expectedKeys.join(', ')}`);
  }
  return canonical;
}

export function parseBackendKind(value: unknown, command: string): AvatarBackendKind {
  const kind = parseRequiredPayloadText(value, 'backendKind', command);
  if (kind !== 'live2d' && kind !== 'vrm') {
    throw invalidPayload(command, 'backendKind must be live2d or vrm');
  }
  return kind;
}

export function parseAvatarAssetRef(value: unknown, command: string): string {
  const ref = parseRequiredPayloadText(value, 'avatarAssetRef', command);
  if (!/^(live2d|vrm)_[a-f0-9]{12}$/u.test(ref)) {
    throw invalidPayload(command, 'avatarAssetRef is invalid');
  }
  return ref;
}

function parseRequiredPayloadText(value: unknown, field: string, command: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalidPayload(command, `${field} is required`);
  }
  return value.trim();
}

export function backendCapabilityProfileRefFor(kind: AvatarBackendKind, avatarAssetRef: string): string {
  return `avatar.backend_profile:${kind}:${avatarAssetRef}:import_validated`;
}

export function invalidPayload(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'invalid-payload',
    message,
    reasonCode: 'electron-agent-center-payload-invalid',
    actionHint: 'send_standard_agent_center_payload',
    details: { command },
  });
}

export function invalidPath(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'invalid-path',
    message,
    reasonCode: 'electron-agent-center-path-invalid',
    actionHint: 'repair_agent_center_managed_resource',
    details: { command },
  });
}

export function invalidAsset(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'invalid-payload',
    message,
    reasonCode: 'electron-agent-center-asset-invalid',
    actionHint: 'inspect_agent_center_asset_manifest',
    details: { command },
  });
}

export function assetTooLarge(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'resource-exhausted',
    message,
    reasonCode: 'agent-presentation-asset-too-large',
    actionHint: 'repair_agent_presentation_material',
    details: { command },
  });
}

export function operationTimedOut(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'resource-exhausted',
    message,
    reasonCode: 'electron-agent-center-operation-timeout',
    actionHint: 'retry_agent_center_operation',
    details: { command },
  });
}

export function notFound(command: string, message: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'not-found',
    message,
    reasonCode: 'electron-agent-center-resource-not-found',
    actionHint: 'import_or_repair_agent_center_resource',
    details: { command },
  });
}
