import { hasElectronInvoke } from '@nimiplatform/kit/shell/renderer/bridge';
import type { StorefrontPreview } from '@nimiplatform/storefront-ui/core';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';
import type {
  LocalDevelopmentRegistration,
  LocalDevelopmentRun,
  LocalDevelopmentWebApproval,
  LocalDevelopmentWebRegistration,
  LocalDevelopmentWebRun,
} from './local-development-types.js';

export type {
  LocalDevelopmentRegistration,
  LocalDevelopmentRun,
  LocalDevelopmentWebApproval,
  LocalDevelopmentWebRegistration,
  LocalDevelopmentWebRun,
} from './local-development-types.js';

export function localDevelopmentBridgeAvailable(): boolean {
  return hasElectronInvoke();
}

export async function listLocalDevelopmentRegistrations(): Promise<LocalDevelopmentRegistration[]> {
  const response = await invokeChecked(
    'local_development_registrations_list',
    {},
    (value) => value,
  );
  if (!Array.isArray(response)) throw new Error('Local development registrations response is invalid');
  return response.map(parseRegistration);
}

export async function resolveLocalDevelopmentTunnelLaunchSelector(selector: string): Promise<string> {
  const validatedSelector = requireSelector(selector);
  const response = await invokeChecked(
    'local_development_tunnel_binding_resolve',
    { payload: { selector: validatedSelector } },
    (value) => value,
  );
  const record = exactRecord(response, ['launchSelector', 'selector']);
  const launchSelector = requireText(record.launchSelector);
  if (record.selector !== validatedSelector || !/^rar_v1_[A-Za-z0-9_-]{43}$/u.test(launchSelector)) {
    throw new Error('Local development tunnel binding response is invalid');
  }
  return launchSelector;
}

export async function removeLocalDevelopmentRegistration(selector: string): Promise<void> {
  const response = await invokeChecked(
    'local_development_registration_remove',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['removed', 'selector']);
  if (record.removed !== true || record.selector !== selector) {
    throw new Error('Local development registration removal response is invalid');
  }
}

export async function startLocalDevelopmentRegistration(
  selector: string,
): Promise<LocalDevelopmentRun> {
  const response = await invokeChecked(
    'local_development_registration_start',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  return parseRun(response);
}

export async function stopLocalDevelopmentRun(selector: string): Promise<void> {
  const response = await invokeChecked(
    'local_development_run_stop',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['selector', 'stopped']);
  if (record.stopped !== true || record.selector !== selector) {
    throw new Error('Local development stop response is invalid');
  }
}

export async function listLocalDevelopmentRuns(): Promise<LocalDevelopmentRun[]> {
  const response = await invokeChecked(
    'local_development_runs_list',
    {},
    (value) => value,
  );
  if (!Array.isArray(response)) throw new Error('Local development runs response is invalid');
  return response.map(parseRun);
}

export async function listLocalDevelopmentWebRuns(): Promise<LocalDevelopmentWebRun[]> {
  const response = await invokeChecked(
    'local_development_web_runs_list',
    {},
    (value) => value,
  );
  if (!Array.isArray(response)) throw new Error('Local development web runs response is invalid');
  return response.map(parseWebRun);
}

export async function stopLocalDevelopmentWebRun(runId: string): Promise<void> {
  const validatedRunId = requirePrefixedSelector(runId, 'dev-run');
  const response = await invokeChecked(
    'local_development_web_run_stop',
    { payload: { runId: validatedRunId } },
    (value) => value,
  );
  const record = exactRecord(response, ['runId', 'stopped']);
  if (record.stopped !== true || record.runId !== validatedRunId) {
    throw new Error('Local development web stop response is invalid');
  }
}

export async function listLocalDevelopmentWebRegistrations(): Promise<LocalDevelopmentWebRegistration[]> {
  const response = await invokeChecked(
    'local_development_web_registrations_list',
    {},
    (value) => value,
  );
  if (!Array.isArray(response)) throw new Error('Local development web registrations response is invalid');
  return response.map(parseWebRegistration);
}

export async function removeLocalDevelopmentWebRegistration(selector: string): Promise<void> {
  const response = await invokeChecked(
    'local_development_web_registration_remove',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['removed', 'selector']);
  if (record.removed !== true || record.selector !== selector) {
    throw new Error('Local development web registration removal response is invalid');
  }
}

export async function listLocalDevelopmentWebApprovals(): Promise<LocalDevelopmentWebApproval[]> {
  const response = await invokeChecked(
    'local_development_web_approvals_list',
    {},
    (value) => value,
  );
  if (!Array.isArray(response)) throw new Error('Local development web approvals response is invalid');
  return response.map(parseWebApproval);
}

export async function resolveLocalDevelopmentWebApproval(requestId: string, approved: boolean): Promise<void> {
  const validatedRequestId = requirePrefixedSelector(requestId, 'dev-web-approval');
  const response = await invokeChecked(
    'local_development_web_approval_resolve',
    { payload: { requestId: validatedRequestId, approved: Boolean(approved) } },
    (value) => value,
  );
  const record = exactRecord(response, ['approved', 'requestId']);
  if (record.requestId !== validatedRequestId || typeof record.approved !== 'boolean') {
    throw new Error('Local development web approval response is invalid');
  }
}

export type LocalDevelopmentProjectReadme = {
  readonly truncated: boolean;
  readonly summary?: string | null;
  readonly content: string | null;
  readonly fileName: string | null;
};

export type LocalDevelopmentProjectIcon = {
  readonly iconDataUrl: string | null;
};

export async function readLocalDevelopmentProjectIcon(
  selector: string,
): Promise<LocalDevelopmentProjectIcon> {
  const response = await invokeChecked(
    'local_development_project_icon',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['iconDataUrl', 'selector']);
  if (record.selector !== selector) throw new Error('Local development icon response is invalid');
  return { iconDataUrl: requireIconDataUrl(record.iconDataUrl) };
}

function requireIconDataUrl(value: unknown): string | null {
  if (value === null) return null;
  // PNG data URLs stay bounded by the host-side read cap (1 MiB binary).
  if (typeof value !== 'string' || value.length > 1_500_000 || !value.startsWith('data:image/png;base64,')) {
    throw new Error('Local development icon response is invalid');
  }
  return value;
}

export type LocalDevelopmentProjectStorefrontHighlight = {
  readonly title: string;
  readonly description: string;
};

export type LocalDevelopmentProjectStorefrontLocale = {
  readonly locale: string;
  readonly displayName: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly highlights: readonly LocalDevelopmentProjectStorefrontHighlight[];
  /** An omitted translation uses the default introduction. Null marks a failed read of a declared file. */
  readonly introductionMarkdown?: string | null;
};

export type LocalDevelopmentProjectStorefrontGalleryItem = {
  readonly id: string;
  readonly defaultUrl: string | null;
  readonly localeUrls: Readonly<Record<string, string>>;
  readonly caption: Readonly<Record<string, string>>;
};

export type LocalStorefrontMissingIntroduction = {
  readonly locale: string;
  readonly file: string;
};

export type LocalDevelopmentStorefrontPreview = StorefrontPreview & {
  readonly missing_introductions?: readonly LocalStorefrontMissingIntroduction[];
};

export type LocalDevelopmentProjectStorefront = {
  readonly preview?: LocalDevelopmentStorefrontPreview;
  readonly previewError?: string;
  readonly category: string;
  readonly defaultLocale: string;
  readonly locales: readonly LocalDevelopmentProjectStorefrontLocale[];
  readonly cover: {
    readonly defaultUrl: string | null;
    readonly localeUrls: Readonly<Record<string, string>>;
  } | null;
  readonly gallery: readonly LocalDevelopmentProjectStorefrontGalleryItem[];
};

export async function readLocalDevelopmentProjectStorefront(
  selector: string,
): Promise<LocalDevelopmentProjectStorefront | null> {
  const response = await invokeChecked(
    'local_development_project_storefront',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['selector', 'storefront']);
  if (record.selector !== selector) throw new Error('Local development storefront response is invalid');
  if (record.storefront === null) return null;
  return record.storefront as LocalDevelopmentProjectStorefront;
}

export async function closeWebStorefrontPreview(selector: string): Promise<void> {
  await invokeChecked('local_development_web_storefront_close', { payload: { selector: requireSelector(selector) } }, () => undefined);
}

export async function readLocalDevelopmentProjectReadme(
  selector: string,
): Promise<LocalDevelopmentProjectReadme> {
  const response = await invokeChecked(
    'local_development_project_readme',
    { payload: { selector: requireSelector(selector) } },
    (value) => value,
  );
  const record = exactRecord(response, ['content', 'fileName', 'selector', 'summary', 'truncated']);
  if (record.selector !== selector || typeof record.truncated !== 'boolean') throw new Error('Local development readme response is invalid');
  return {
    truncated: record.truncated,
    content: requireReadmeText(record.content),
    summary: record.summary === null ? null : requireText(record.summary),
    fileName: record.fileName === null ? null : requireText(record.fileName),
  };
}

function requireReadmeText(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 131_072) {
    throw new Error('Local development readme response is invalid');
  }
  return value;
}

export function parseRegistration(value: unknown): LocalDevelopmentRegistration {
  const record = exactRecord(value, [
    'appAccess',
    'aiConfigAllowedRoutes',
    'appId',
    'canonicalProjectRoot',
    'capabilityContractRefs',
    'declarationGeneration',
    'displayName',
    'registeredAtUnixMs',
    'selector',
    'shell',
    'sourceGeneration',
    'updatedAtUnixMs',
  ], ['receiverSelectorDigest']);
  if ('receiverSelectorDigest' in record && (typeof record.receiverSelectorDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(record.receiverSelectorDigest))) {
    throw new Error('Invalid local development receiver selector digest');
  }
  if (record.shell !== 'electron' || !Array.isArray(record.appAccess) || !Array.isArray(record.capabilityContractRefs)) {
    throw new Error('Local development registration response is invalid');
  }
  return {
    selector: requireSelector(record.selector),
    appId: requireText(record.appId),
    displayName: requireText(record.displayName),
    canonicalProjectRoot: requireText(record.canonicalProjectRoot),
    shell: 'electron',
    appAccess: record.appAccess.map(requireText),
    aiConfigAllowedRoutes: requireAIConfigAllowedRoutes(record.aiConfigAllowedRoutes),
    capabilityContractRefs: record.capabilityContractRefs.map(requireText),
    ...(typeof record.receiverSelectorDigest === 'string'
      ? { receiverSelectorDigest: record.receiverSelectorDigest } : {}),
    sourceGeneration: requireInteger(record.sourceGeneration, 1),
    declarationGeneration: requireInteger(record.declarationGeneration, 1),
    registeredAtUnixMs: requireInteger(record.registeredAtUnixMs, 1),
    updatedAtUnixMs: requireInteger(record.updatedAtUnixMs, 1),
  };
}

function requireAIConfigAllowedRoutes(value: unknown): readonly ('local' | 'cloud' | 'external')[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) {
    throw new Error('Local development registration response is invalid');
  }
  const routes = value.map((route) => {
    if (route !== 'local' && route !== 'cloud' && route !== 'external') {
      throw new Error('Local development registration response is invalid');
    }
    return route;
  });
  if (new Set(routes).size !== routes.length) {
    throw new Error('Local development registration response is invalid');
  }
  return routes;
}

function parseRun(value: unknown): LocalDevelopmentRun {
  const record = requiredRecord(value);
  const expectedKeys = [
    'selector',
    'appId',
    'canonicalProjectRoot',
    'displayName',
    'hostGeneration',
    'message',
    'retryable',
    ...(Object.hasOwn(record, 'reasonCode') ? ['reasonCode'] : []),
    'shell',
    'state',
  ];
  exactRecord(record, expectedKeys);
  if (record.shell !== 'electron' || typeof record.retryable !== 'boolean') {
    throw new Error('Local development run response is invalid');
  }
  return {
    selector: requireSelector(record.selector),
    appId: requireText(record.appId),
    displayName: requireText(record.displayName),
    canonicalProjectRoot: requireText(record.canonicalProjectRoot),
    shell: 'electron',
    state: requireText(record.state),
    message: requireText(record.message),
    ...(record.reasonCode === undefined ? {} : { reasonCode: requireText(record.reasonCode) }),
    retryable: record.retryable,
    hostGeneration: requireInteger(record.hostGeneration, 0),
  };
}

function parseWebRun(value: unknown): LocalDevelopmentWebRun {
  const record = exactRecord(value, [
    'appId',
    'canonicalProjectRoot',
    'displayName',
    'origin',
    'runId',
    'selector',
    'shell',
    'startedAtUnixMs',
    'state',
  ]);
  if (record.shell !== 'web' || record.state !== 'running') {
    throw new Error('Local development web run response is invalid');
  }
  return {
    runId: requirePrefixedSelector(record.runId, 'dev-run'),
    selector: requireSelector(record.selector),
    appId: requireText(record.appId),
    displayName: requireText(record.displayName),
    canonicalProjectRoot: requireText(record.canonicalProjectRoot),
    origin: requireText(record.origin),
    shell: 'web',
    state: 'running',
    startedAtUnixMs: requireInteger(record.startedAtUnixMs, 1),
  };
}

function parseWebRegistration(value: unknown): LocalDevelopmentWebRegistration {
  const record = exactRecord(value, [
    'appAccess',
    'appId',
    'canonicalProjectRoot',
    'capabilityContractRefs',
    'declarationGeneration',
    'displayName',
    'registeredAtUnixMs',
    'selector',
    'shell',
    'sourceGeneration',
    'updatedAtUnixMs',
  ]);
  if (record.shell !== 'web' || !Array.isArray(record.appAccess) || !Array.isArray(record.capabilityContractRefs)) {
    throw new Error('Local development web registration response is invalid');
  }
  return {
    selector: requireSelector(record.selector),
    appId: requireText(record.appId),
    displayName: requireText(record.displayName),
    canonicalProjectRoot: requireText(record.canonicalProjectRoot),
    shell: 'web',
    appAccess: record.appAccess.map(requireText),
    capabilityContractRefs: record.capabilityContractRefs.map(requireText),
    sourceGeneration: requireInteger(record.sourceGeneration, 1),
    declarationGeneration: requireInteger(record.declarationGeneration, 1),
    registeredAtUnixMs: requireInteger(record.registeredAtUnixMs, 1),
    updatedAtUnixMs: requireInteger(record.updatedAtUnixMs, 1),
  };
}

function parseWebApproval(value: unknown): LocalDevelopmentWebApproval {
  const record = exactRecord(value, [
    'accountDisplayName',
    'appAccess',
    'appId',
    'canonicalProjectRoot',
    'capabilityContractRefs',
    'createdAtUnixMs',
    'displayName',
    'origin',
    'requestId',
  ]);
  if (!Array.isArray(record.appAccess) || !Array.isArray(record.capabilityContractRefs)) {
    throw new Error('Local development web approval response is invalid');
  }
  return {
    requestId: requirePrefixedSelector(record.requestId, 'dev-web-approval'),
    appId: requireText(record.appId),
    displayName: requireText(record.displayName),
    canonicalProjectRoot: requireText(record.canonicalProjectRoot),
    origin: requireText(record.origin),
    appAccess: record.appAccess.map(requireText),
    capabilityContractRefs: record.capabilityContractRefs.map(requireText),
    accountDisplayName: requireText(record.accountDisplayName),
    createdAtUnixMs: requireInteger(record.createdAtUnixMs, 1),
  };
}

function exactRecord(value: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  const record = requiredRecord(value);
  if (keys.some(key => !Object.hasOwn(record, key)) || Object.keys(record).some(key => !keys.includes(key) && !optional.includes(key))) {
    throw new Error('Local development response is invalid');
  }
  return record;
}

function requiredRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Local development response is invalid');
  }
  return value as Record<string, unknown>;
}

function requireSelector(value: unknown): string {
  return requirePrefixedSelector(value, 'dev-project');
}

function requirePrefixedSelector(value: unknown, prefix: string): string {
  const selected = requireText(value);
  if (!selected.startsWith(`${prefix}-`) || selected.length > 160 || !/^[A-Za-z0-9_-]+$/u.test(selected)) {
    throw new Error('Local development selector is invalid');
  }
  return selected;
}

function requireText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value.trim() !== value) {
    throw new Error('Local development text is invalid');
  }
  return value;
}

function requireInteger(value: unknown, minimum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < minimum) {
    throw new Error('Local development integer is invalid');
  }
  return Number(value);
}
