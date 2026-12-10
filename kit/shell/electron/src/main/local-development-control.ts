import path from 'node:path';

import { resolveNimiElectronProtectedLocalBindingPackage } from './local-app-host.js';
import { loadNimiElectronProtectedLocalPackage } from './protected-local-binding-loader.js';
import { NimiElectronShellHostError } from './types.js';

type NativeJsonOutcome =
  | { readonly status: 'ok'; readonly value: unknown }
  | { readonly status: 'error'; readonly reasonCode: unknown; readonly retryable: unknown; readonly reasonMetadata?: unknown };

const NATIVE_CONTROL_DEADLINE_MS = 20_000;
const MAX_WEB_SDP_BYTES = 256 * 1024;
const MAX_WEB_DISCONNECT_CONNECTION_IDS = 256;
const LOCAL_DEV_WEB_SUBDOMAIN_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.localhost$/u;

export type NimiElectronLocalDevelopmentShell = 'electron' | 'web';

export type NimiElectronLocalDevelopmentProject = {
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly canonicalManifestPath: string;
  readonly shell: NimiElectronLocalDevelopmentShell;
  readonly appAccess: readonly string[];
  readonly sourceGeneration: number;
  readonly declarationGeneration: number;
};

export type NimiElectronLocalDevelopmentRegistration = {
  /** Main-process private management selector. Never project to a renderer. */
  readonly registrationHandle: string;
  readonly project: NimiElectronLocalDevelopmentProject;
  readonly registeredAtUnixMs: number;
  readonly updatedAtUnixMs: number;
};

export type NimiElectronLocalDevelopmentBinding = {
  readonly desktopRegisterLocalDevelopmentProject: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopListLocalDevelopmentRegistrations: () => Promise<NativeJsonOutcome>;
  readonly desktopRemoveLocalDevelopmentRegistration: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopLaunchLocalDevelopmentHost: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopLocalDevelopmentRunAccess: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopLocalDevelopmentHostStatus: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopFocusLocalDevelopmentHost: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopTerminateLocalDevelopmentHost: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopEndLocalDevelopmentRun: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopConnectLocalDevelopmentWebPeer: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
  readonly desktopDisconnectLocalDevelopmentWebPeers: (input: Readonly<Record<string, unknown>>) => Promise<NativeJsonOutcome>;
};

export type NimiElectronLocalDevelopmentWebPeerConnectInput = {
  readonly registrationHandle: string;
  readonly supervisorRunId: string;
  readonly origin: string;
  readonly offerSdp: string;
};

export type NimiElectronLocalDevelopmentWebPeerConnectResult = {
  readonly connectionId: string;
  readonly answerSdp: string;
  readonly expiresAtUnixMs: number;
};

export type NimiElectronLocalDevelopmentWebPeersDisconnectInput = {
  readonly registrationHandle: string;
  readonly supervisorRunId: string;
  readonly connectionIds: readonly string[];
};

export type NimiElectronLocalDevelopmentWebPeersDisconnectResult = {
  readonly closedPeers: number;
};

export type NimiElectronLocalDevelopmentControl = {
  readonly register: (input: {
    readonly expectedAppId: string;
    readonly projectRoot: string;
    readonly shell: NimiElectronLocalDevelopmentShell;
    readonly supervisorRunId: string;
  }) => Promise<NimiElectronLocalDevelopmentRegistration>;
  readonly listRegistrations: () => Promise<readonly NimiElectronLocalDevelopmentRegistration[]>;
  readonly removeRegistration: (registrationHandle: string) => Promise<void>;
  readonly launch: (input: {
    readonly registrationHandle: string;
    readonly supervisorRunId: string;
    readonly shell: NimiElectronLocalDevelopmentShell;
    readonly hostExecutablePath: string;
    readonly rendererOrigin: string;
    readonly hostArguments: readonly string[];
    readonly workingDirectory: string;
  }) => Promise<{
    readonly processId: number;
    readonly bindDeadlineUnixMs: number;
    /** Runtime-derived Host technical profile root of this launch. */
    readonly hostProfileRoot: string;
  }>;
  /** Host-private scope comparison; never forward executionScopeRef to a renderer or App. */
  readonly access: (registrationHandle: string, supervisorRunId: string) => Promise<{ readonly available: boolean; readonly reasonCode: string; readonly executionScopeRef: string }>;
  readonly hostStatus: (supervisorRunId: string) => Promise<{ readonly running: boolean; readonly exitCode: number | null }>;
  readonly focusHost: (supervisorRunId: string) => Promise<void>;
  readonly terminateHost: (supervisorRunId: string) => Promise<void>;
  readonly endRun: (registrationHandle: string, supervisorRunId: string) => Promise<void>;
  readonly connectLocalDevelopmentWebPeer: (
    input: NimiElectronLocalDevelopmentWebPeerConnectInput,
  ) => Promise<NimiElectronLocalDevelopmentWebPeerConnectResult>;
  readonly disconnectLocalDevelopmentWebPeers: (
    input: NimiElectronLocalDevelopmentWebPeersDisconnectInput,
  ) => Promise<NimiElectronLocalDevelopmentWebPeersDisconnectResult>;
};

class ElectronLocalDevelopmentControl implements NimiElectronLocalDevelopmentControl {
  private registrationListInFlight: Promise<readonly NimiElectronLocalDevelopmentRegistration[]> | null = null;
  constructor(private readonly binding: NimiElectronLocalDevelopmentBinding) {}

  async register(input: Parameters<NimiElectronLocalDevelopmentControl['register']>[0]) {
    return parseRegistration(await invokeNative(
      () => this.binding.desktopRegisterLocalDevelopmentProject({
        expectedAppId: boundedText(input.expectedAppId),
        projectRoot: boundedText(input.projectRoot),
        shell: shell(input.shell),
        supervisorRunId: identifier(input.supervisorRunId),
      }),
      'register_local_development_project',
    ));
  }

  listRegistrations() {
    if (this.registrationListInFlight) return this.registrationListInFlight;
    const request = invokeNative(
      () => this.binding.desktopListLocalDevelopmentRegistrations(),
      'list_local_development_registrations',
    ).then((value) => {
      if (!Array.isArray(value)) invalid();
      return value.map(parseRegistration);
    }).finally(() => { this.registrationListInFlight = null; });
    this.registrationListInFlight = request;
    return request;
  }

  async removeRegistration(registrationHandle: string) {
    const value = exact(await invokeNative(
      () => this.binding.desktopRemoveLocalDevelopmentRegistration({
        registrationHandle: identifier(registrationHandle),
      }),
      'remove_local_development_registration',
    ), ['removed']);
    if (value.removed !== true) invalid();
  }

  async launch(input: Parameters<NimiElectronLocalDevelopmentControl['launch']>[0]) {
    const targetShell = shell(input.shell);
    if (targetShell === 'web') invalid();
    const value = exact(await invokeNative(
      () => this.binding.desktopLaunchLocalDevelopmentHost({
        registrationHandle: identifier(input.registrationHandle),
        supervisorRunId: identifier(input.supervisorRunId),
        shell: targetShell,
        hostExecutablePath: boundedText(input.hostExecutablePath),
        rendererOrigin: boundedText(input.rendererOrigin),
        hostArguments: input.hostArguments.map(boundedText),
        workingDirectory: boundedText(input.workingDirectory),
      }),
      'launch_local_development_host',
    ), ['bindDeadlineUnixMs', 'hostProfileRoot', 'processId']);
    return {
      processId: integer(value.processId, 1),
      bindDeadlineUnixMs: integer(value.bindDeadlineUnixMs, Date.now() + 1),
      hostProfileRoot: absolutePath(value.hostProfileRoot),
    };
  }

  async access(registrationHandle: string, supervisorRunId: string) {
    const value = exact(await invokeNative(() => this.binding.desktopLocalDevelopmentRunAccess({ registrationHandle: identifier(registrationHandle), supervisorRunId: identifier(supervisorRunId) }), 'local_development_run_access'), ['available', 'reasonCode', 'executionScopeRef']);
    if (typeof value.available !== 'boolean' || typeof value.reasonCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,127}$/u.test(value.reasonCode) || typeof value.executionScopeRef !== 'string'
      || (value.available ? !/^execution_scope_[A-Za-z0-9_-]{43}$/u.test(value.executionScopeRef) || value.reasonCode !== 'ACTION_EXECUTED' : value.executionScopeRef !== '')) invalid();
    return { available: value.available, reasonCode: value.reasonCode, executionScopeRef: value.executionScopeRef };
  }

  async hostStatus(supervisorRunId: string) {
    const value = exact(await invokeNative(
      () => this.binding.desktopLocalDevelopmentHostStatus({ supervisorRunId: identifier(supervisorRunId) }),
      'local_development_host_status',
    ), ['running', 'exitCode']);
    if (typeof value.running !== 'boolean'
      || (value.exitCode !== null && (!Number.isSafeInteger(value.exitCode) || Number(value.exitCode) < 0 || Number(value.exitCode) > 0xffffffff))
      || (value.running && value.exitCode !== null)) invalid();
    return { running: value.running, exitCode: value.exitCode as number | null };
  }

  async focusHost(supervisorRunId: string) {
    const value = exact(await invokeNative(
      () => this.binding.desktopFocusLocalDevelopmentHost({ supervisorRunId: identifier(supervisorRunId) }),
      'focus_local_development_host',
    ), ['focused']);
    if (value.focused !== true) invalid();
  }

  async terminateHost(supervisorRunId: string) {
    const value = exact(await invokeNative(
      () => this.binding.desktopTerminateLocalDevelopmentHost({ supervisorRunId: identifier(supervisorRunId) }),
      'terminate_local_development_host',
    ), ['terminated']);
    if (value.terminated !== true) invalid();
  }

  async endRun(registrationHandle: string, supervisorRunId: string) {
    const value = exact(await invokeNative(
      () => this.binding.desktopEndLocalDevelopmentRun({
        registrationHandle: identifier(registrationHandle),
        supervisorRunId: identifier(supervisorRunId),
      }),
      'end_local_development_run',
    ), ['ended']);
    if (value.ended !== true) invalid();
  }

  async connectLocalDevelopmentWebPeer(input: NimiElectronLocalDevelopmentWebPeerConnectInput) {
    const value = exact(await invokeNative(
      () => this.binding.desktopConnectLocalDevelopmentWebPeer({
        registrationHandle: identifier(input.registrationHandle),
        supervisorRunId: identifier(input.supervisorRunId),
        origin: webPeerOrigin(input.origin),
        offerSdp: sdpText(input.offerSdp),
      }),
      'connect_local_development_web_peer',
    ), ['answerSdp', 'connectionId', 'expiresAtUnixMs']);
    return {
      connectionId: webConnectionId(value.connectionId),
      answerSdp: sdpText(value.answerSdp),
      expiresAtUnixMs: integer(value.expiresAtUnixMs, 1),
    };
  }

  async disconnectLocalDevelopmentWebPeers(input: NimiElectronLocalDevelopmentWebPeersDisconnectInput) {
    if (!Array.isArray(input.connectionIds) || input.connectionIds.length > MAX_WEB_DISCONNECT_CONNECTION_IDS) {
      invalid();
    }
    const connectionIds = input.connectionIds.map(webConnectionId);
    const value = exact(await invokeNative(
      () => this.binding.desktopDisconnectLocalDevelopmentWebPeers({
        registrationHandle: identifier(input.registrationHandle),
        supervisorRunId: identifier(input.supervisorRunId),
        connectionIds,
      }),
      'disconnect_local_development_web_peers',
    ), ['closedPeers']);
    return {
      closedPeers: integer(value.closedPeers, 0),
    };
  }
}

class LazyElectronLocalDevelopmentControl implements NimiElectronLocalDevelopmentControl {
  private control: NimiElectronLocalDevelopmentControl | undefined;

  private resolve(): NimiElectronLocalDevelopmentControl {
    this.control ??= new ElectronLocalDevelopmentControl(loadPlatformBinding());
    return this.control;
  }

  register: NimiElectronLocalDevelopmentControl['register'] = (input) => this.resolve().register(input);
  listRegistrations: NimiElectronLocalDevelopmentControl['listRegistrations'] = () => this.resolve().listRegistrations();
  removeRegistration: NimiElectronLocalDevelopmentControl['removeRegistration'] = (handle) => this.resolve().removeRegistration(handle);
  launch: NimiElectronLocalDevelopmentControl['launch'] = (input) => this.resolve().launch(input);
  access: NimiElectronLocalDevelopmentControl['access'] = (registration, run) => this.resolve().access(registration, run);
  hostStatus: NimiElectronLocalDevelopmentControl['hostStatus'] = (id) => this.resolve().hostStatus(id);
  focusHost: NimiElectronLocalDevelopmentControl['focusHost'] = (id) => this.resolve().focusHost(id);
  terminateHost: NimiElectronLocalDevelopmentControl['terminateHost'] = (id) => this.resolve().terminateHost(id);
  endRun: NimiElectronLocalDevelopmentControl['endRun'] = (handle, runId) => this.resolve().endRun(handle, runId);
  connectLocalDevelopmentWebPeer: NimiElectronLocalDevelopmentControl['connectLocalDevelopmentWebPeer'] = (input) => (
    this.resolve().connectLocalDevelopmentWebPeer(input)
  );
  disconnectLocalDevelopmentWebPeers: NimiElectronLocalDevelopmentControl['disconnectLocalDevelopmentWebPeers'] = (input) => (
    this.resolve().disconnectLocalDevelopmentWebPeers(input)
  );
}

export function createNimiElectronLocalDevelopmentControl(): NimiElectronLocalDevelopmentControl {
  return new LazyElectronLocalDevelopmentControl();
}

/** @internal Focused contract-test seam. */
export function createNimiElectronLocalDevelopmentControlForBinding(
  binding: NimiElectronLocalDevelopmentBinding,
): NimiElectronLocalDevelopmentControl {
  return new ElectronLocalDevelopmentControl(validateBinding(binding));
}

async function invokeNative(invoke: () => Promise<NativeJsonOutcome>, operation: string): Promise<unknown> {
  let outcome: NativeJsonOutcome;
  let timer: NodeJS.Timeout | undefined;
  try {
    outcome = await Promise.race([
      invoke(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('protected-native-control-timeout')), NATIVE_CONTROL_DEADLINE_MS);
      }),
    ]);
  } catch {
    throw controlError('runtime-service-untrusted', false, operation);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (outcome?.status === 'error') {
    if (typeof outcome.reasonCode !== 'string'
      || !/^[A-Za-z][A-Za-z0-9_-]{0,127}$/u.test(outcome.reasonCode)
      || typeof outcome.retryable !== 'boolean') {
      throw controlError('runtime-service-untrusted', false, operation);
    }
    if (process.env.NIMI_PROTECTED_LOCAL_DIAGNOSTICS === '1') {
      const stage = isRecord(outcome.reasonMetadata) ? outcome.reasonMetadata.diagnostic_stage : undefined;
      const errno = isRecord(outcome.reasonMetadata) ? outcome.reasonMetadata.native_errno : undefined;
      const nativeErrno = typeof errno === 'string' && /^[1-9]\d{0,9}$/u.test(errno)
        && Number(errno) <= 2_147_483_647 ? Number(errno) : undefined;
      console.warn('[protected-local development-control] failed', {
        operation,
        reasonCode: outcome.reasonCode,
        diagnosticStage: typeof stage === 'string' && /^[a-z][a-z0-9-]{0,95}$/u.test(stage) ? stage : 'none',
        ...(nativeErrno === undefined ? {} : { nativeErrno }),
      });
    }
    throw controlError(outcome.reasonCode, outcome.retryable, operation);
  }
  if (outcome?.status !== 'ok') throw controlError('runtime-service-untrusted', false, operation);
  return outcome.value;
}

function parseRegistration(value: unknown): NimiElectronLocalDevelopmentRegistration {
  const row = exact(value, ['project', 'registeredAtUnixMs', 'registrationHandle', 'updatedAtUnixMs']);
  return {
    registrationHandle: identifier(row.registrationHandle),
    project: parseProject(row.project),
    registeredAtUnixMs: integer(row.registeredAtUnixMs, 1),
    updatedAtUnixMs: integer(row.updatedAtUnixMs, 1),
  };
}

function parseProject(value: unknown): NimiElectronLocalDevelopmentProject {
  const row = exact(value, [
    'appAccess', 'appId', 'canonicalManifestPath', 'canonicalProjectRoot',
    'declarationGeneration', 'displayName', 'shell', 'sourceGeneration',
  ]);
  if (!Array.isArray(row.appAccess)) invalid();
  const appAccess = row.appAccess.map(boundedText);
  return {
    appId: boundedText(row.appId),
    displayName: boundedText(row.displayName),
    canonicalProjectRoot: boundedText(row.canonicalProjectRoot),
    canonicalManifestPath: boundedText(row.canonicalManifestPath),
    shell: shell(row.shell),
    appAccess,
    sourceGeneration: integer(row.sourceGeneration, 1),
    declarationGeneration: integer(row.declarationGeneration, 1),
  };
}

function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== [...keys].sort().join('|')) invalid();
  return value;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) invalid();
  return value;
}

function boundedText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || value.trim() !== value) invalid();
  return value;
}

function absolutePath(value: unknown): string {
  const text = boundedText(value);
  if (!path.isAbsolute(text) || path.normalize(text) !== text) invalid();
  return text;
}

function integer(value: unknown, minimum: number): number {
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric < minimum) invalid();
  return numeric;
}

function shell(value: unknown): NimiElectronLocalDevelopmentShell {
  if (value !== 'electron' && value !== 'web') invalid();
  return value;
}

function webPeerOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || value.trim() !== value) invalid();
  let parsed: URL;
  try { parsed = new URL(value); } catch { invalid(); }
  const loopbackHost = parsed.hostname === '127.0.0.1'
    || parsed.hostname === 'localhost'
    || LOCAL_DEV_WEB_SUBDOMAIN_HOST.test(parsed.hostname);
  if (parsed.protocol !== 'http:' || !parsed.port || !loopbackHost
    || parsed.username || parsed.password || parsed.pathname !== '/'
    || parsed.search || parsed.hash || parsed.origin !== value) {
    invalid();
  }
  return value;
}

function sdpText(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_WEB_SDP_BYTES || value.includes('\0')) {
    invalid();
  }
  return value;
}

function webConnectionId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || !/^[A-Za-z0-9_.:-]+$/u.test(value)) {
    invalid();
  }
  return value;
}

function validateBinding(value: unknown): NimiElectronLocalDevelopmentBinding {
  const methods = [
    'desktopRegisterLocalDevelopmentProject',
    'desktopListLocalDevelopmentRegistrations',
    'desktopRemoveLocalDevelopmentRegistration',
    'desktopLaunchLocalDevelopmentHost',
    'desktopLocalDevelopmentRunAccess',
    'desktopLocalDevelopmentHostStatus',
    'desktopFocusLocalDevelopmentHost',
    'desktopTerminateLocalDevelopmentHost',
    'desktopEndLocalDevelopmentRun',
    'desktopConnectLocalDevelopmentWebPeer',
    'desktopDisconnectLocalDevelopmentWebPeers',
  ];
  if (!isRecord(value) || methods.some((method) => typeof value[method] !== 'function')) {
    throw controlError('runtime-service-untrusted', false, 'load_local_development_control');
  }
  return value as NimiElectronLocalDevelopmentBinding;
}

function loadPlatformBinding(): NimiElectronLocalDevelopmentBinding {
  try {
    const packageName = resolveNimiElectronProtectedLocalBindingPackage(process.platform, process.arch);
    return validateBinding(loadNimiElectronProtectedLocalPackage(packageName));
  } catch (error) {
    if (error instanceof NimiElectronShellHostError) throw error;
    throw controlError('protected-carrier-required', false, 'load_local_development_control');
  }
}

function controlError(reasonCode: string, retryable: boolean, operation: string): NimiElectronShellHostError {
  const code = reasonCode === 'protected-carrier-required'
    ? 'protected-carrier-required'
    : reasonCode === 'runtime-service-unavailable'
      ? 'runtime-service-unavailable'
      : reasonCode === 'runtime-service-repair-required'
        ? 'runtime-service-repair-required'
        : reasonCode === 'runtime-service-untrusted'
          ? 'runtime-service-untrusted'
          : reasonCode === 'runtime-service-error-unclassified'
            ? 'runtime-service-error-unclassified'
            : reasonCode === 'resource-exhausted'
              ? 'resource-exhausted'
              : 'runtime-permission-denied';
  return new NimiElectronShellHostError({
    code,
    message: reasonCode,
    reasonCode,
    actionHint: retryable ? 'retry_local_development_operation' : 'refresh_local_development_projection',
    source: reasonCode === 'protected-carrier-required' ? 'electron' : 'runtime',
    details: { operation, retryable },
  });
}

function invalid(): never {
  throw controlError('runtime-service-untrusted', false, 'parse_local_development_projection');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
