import { localStorefrontPreview, type LocalStorefrontPreviewResult } from './local-storefront-preview.js';
import type { DesktopExecutorObservation } from './execution-notices-host.js';
import type { SystemEntryFocusAuthorization } from './system-entry-admission.js';
import { parseSystemEntryFocusContext } from '../src/shell/shared/system-entry-types.js';
import { PNG } from 'pngjs';
import { parse as parseYaml } from 'yaml';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { lstat, open, readFile, readdir, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import {
  createNimiElectronDeveloperModeStatusProbe,
  createNimiElectronLocalDevelopmentControl,
  NIMI_APP_HOST_RESTART_EXIT_CODE,
  type NimiElectronDeveloperModeStatus,
  type NimiElectronLocalDevelopmentControl,
  type NimiElectronLocalDevelopmentRegistration,
  type NimiElectronShellFileProtocolHost,
} from '@nimiplatform/kit/shell/electron/main';
import {
  extractActiveWebDevAccount,
  LOCAL_DEVELOPMENT_WEB_CONNECT_MAX_BYTES,
  LocalDevelopmentWebError,
  parseWebDevConnectionIds,
  parseWebDevOfferSdp,
  parseWebDevOrigin,
  projectPublicWebDevAccount,
  WebDevApprovalStore,
  type PublicWebDevAccount,
  type PublicWebDevAppSummary,
  type PublicWebDevelopmentApproval,
  type PublicWebDevelopmentRegistration,
  type PublicWebDevelopmentRun,
  type WebDevAccountStatusInput,
  type WebDevAccountSummary,
} from './local-development-web.js';
import {
  createDesktopElectronLocalDevelopmentPresencePublisher,
  type DesktopElectronLocalDevelopmentPresencePublisher,
} from './local-development-presence.js';
import {
  canonicalElectronMain,
  ElectronLocalDevelopmentPlanError,
  readElectronCapabilityContractRefs,
  resolveElectronLocalDevelopmentPlan,
  type ElectronLocalDevelopmentPlan,
} from './local-development-plan.js';
import { resolveLocalDevelopmentElectronHostLaunch } from './local-development-host-arguments.js';
import {
  createDesktopDataRootOperationGate,
  type DesktopDataRootOperationGate,
} from './data-root-operation-gate.js';
import {
  assertLocalDevelopmentRendererOriginAvailable,
  localDevelopmentRendererEndpoint,
  spawnLocalDevelopmentPackageScript,
  terminateLocalDevelopmentProcessTree as terminateTree,
  type LocalDevelopmentPackageScript,
  waitForLocalDevelopmentRenderer as waitForRenderer,
} from './local-development-host-process.js';
import {
  exactLocalDevelopmentObject as exact,
  exactNestedLocalDevelopmentPayload as exactNestedPayload,
  localDevelopmentCdpPort as cdpPort,
  localDevelopmentSelector as selector,
  localDevelopmentText as text,
  readLocalDevelopmentJsonBody as readJsonBody,
  writeLocalDevelopmentJson as json,
} from './local-development-host-protocol.js';

const COMMANDS = new Set([
  'local_development_registrations_list',
  'local_development_runs_list',
  'local_development_registration_remove',
  'local_development_registration_start',
  'local_development_registration_focus',
  'local_development_run_stop',
  'local_development_project_readme',
  'local_development_project_icon',
  'local_development_project_storefront',
  'local_development_web_storefront_close',
  'local_development_web_runs_list',
  'local_development_web_run_stop',
  'local_development_web_registrations_list',
  'local_development_web_registration_remove',
  'local_development_web_approvals_list',
  'local_development_web_approval_resolve',
  'local_development_tunnel_binding_resolve',
]);
const PROJECT_README_MAX_BYTES = 96 * 1024;
const PROJECT_ICON_MAX_BYTES = 512 * 1024;
const PROJECT_STOREFRONT_IMAGE_MAX_BYTES = 512 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEALTH_MS = 2_000;
const WEB_HEALTH_MS = 10_000;
const LAUNCHER_LEASE_MS = 10_000;
const WEB_LAUNCHER_LEASE_MS = 30_000;
const WEB_APPROVAL_TIMEOUT_MS = 120_000;
const REBUILD_DEBOUNCE_MS = 450;
const DEVTOOLS_ACTIVE_PORT_FILE = 'DevToolsActivePort';
const DEVTOOLS_ACTIVE_PORT_TIMEOUT_MS = 15_000;
const RESTARTABLE_RUN_STATES = new Set([
  'failed',
  'project-changed',
  'registration-unavailable',
  'registration-removed',
  'stopped',
]);
type LaunchOrigin = 'launcher' | 'desktop' | 'activity';
type RunReleasePolicy = 'required' | 'quit-after-process-exit';

type RunStatus = {
  readonly schemaVersion: 1;
  readonly runId: string;
  state: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'electron';
  readonly rendererOrigin: string;
  message: string;
  reasonCode?: string;
  retryable: boolean;
  hostGeneration: number;
  cdpPort?: number;
  logSequence: number;
  logs: Array<{ readonly sequence: number; readonly stream: string; readonly message: string }>;
};

type RunContext = {
  readonly onExecutorChanged?: (value: DesktopExecutorObservation) => void;
  readonly onRunStateChanged?: () => void;
  readonly intentSequence: number;
  readonly developerModeRevision: number;
  readonly status: RunStatus;
  readonly plan: ElectronLocalDevelopmentPlan;
  readonly requestedCdpPort?: number;
  cdpPort?: number;
  readonly supervisorRunId: string;
  desktopManaged: boolean;
  registrationOwnerHandle?: string;
  registrationHandle?: string;
  pendingEndRunRegistrationHandle?: string;
  buildChild?: ChildProcessWithoutNullStreams;
  renderer?: ChildProcessWithoutNullStreams;
  watcher?: FSWatcher;
  healthTimer?: ReturnType<typeof setInterval>;
  launcherLeaseTimer?: ReturnType<typeof setTimeout>;
  rebuildTimer?: ReturnType<typeof setTimeout>;
  stopPromise?: Promise<void>;
  teardownPromise?: Promise<void>;
  stopped: boolean;
  stoppedCleanupComplete: boolean;
  tearingDown: boolean;
  supervising: boolean;
  rebuilding: boolean;
  rebuildRequested: boolean;
  refreshingRegistration: boolean;
  refreshRegistrationPromise?: Promise<void>;
  recoveringRuntimeTransport: boolean;
  electronSourceFingerprint?: string;
  electronSourceWatchTriggers?: Set<string>;
};

type RendererRegistration = {
  readonly receiverSelectorDigest?: string;
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'electron';
  readonly appAccess: readonly string[];
  readonly sourceUnavailable?: true;
  readonly capabilityContractRefs: readonly string[];
  readonly sourceGeneration: number;
  readonly declarationGeneration: number;
  readonly registeredAtUnixMs: number;
  readonly updatedAtUnixMs: number;
};

export type LocalDevelopmentWebHostDependencies = {
  readonly readDeveloperModeStatus?: () => Promise<Pick<NimiElectronDeveloperModeStatus, 'state' | 'revision'>>;
  readonly readAccountSessionStatus?: () => Promise<WebDevAccountStatusInput | null>;
  readonly confirmWebDevelopment?: (request: PublicWebDevelopmentApproval) => Promise<boolean>;
  readonly focusHomeWindow?: () => Promise<void>;
  readonly onPendingWebApprovalsChanged?: () => void;
  readonly webApprovalTimeoutMs?: number;
  readonly webLauncherLeaseMs?: number;
};

type WebDevRunContext = {
  readonly runId: string;
  readonly supervisorRunId: string;
  readonly registrationHandle: string;
  readonly origin: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
  readonly sourceRevision: number;
  readonly accountGeneration: string;
  readonly startedAtUnixMs: number;
  stopping: boolean;
  stopped: boolean;
  stopPromise?: Promise<void>;
  launcherLeaseTimer?: ReturnType<typeof setTimeout>;
};

type PendingWebApprovalContext = {
  readonly projection: PublicWebDevelopmentApproval;
  readonly realmEnvironmentId: string;
  readonly accountId: string;
  readonly accountGeneration: string;
  readonly registrationHandle: string;
  readonly settle: (approved: boolean) => void;
};

export type DesktopElectronLocalDevelopmentHost = {
  readonly commandHandlers: Readonly<Record<string, (context: {
    readonly command: string;
    readonly payload: Readonly<Record<string, unknown>>;
  }) => Promise<unknown>>>;
  readonly shutdown: () => Promise<void>;
  /** Starts the exact Runtime-resolved registration; an active run is reused. */
  readonly startRegistrationHandle: (registrationHandle: string, focusRunning?: boolean) => Promise<boolean>;
  readonly focusRunningRegistration: (selector: string, authorize: () => Promise<() => void>) => Promise<unknown>;
  /** Stops every development run for a data-root handoff; runs are not restarted. */
  readonly quiesceDataRoot: () => Promise<void>;
  /** Whether any development run is starting or running. */
  readonly hasActiveRuns: () => boolean;
  readonly quitImpact: () => readonly string[];
  readonly resumeAfterFailedShutdown: () => Promise<void>;
  readonly observeAccountProjection: (projection: WebDevAccountStatusInput | null) => void;
};

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-035f
export async function createDesktopElectronLocalDevelopmentHost(input: {
  readonly homeDirectory: string;
  readonly authorizeSystemEntryFocus: SystemEntryFocusAuthorization;
  readonly onExecutorChanged?: (value: DesktopExecutorObservation) => void;
  readonly onRegistrationsChanged?: () => void;
  readonly control?: NimiElectronLocalDevelopmentControl;
  readonly operationGate?: DesktopDataRootOperationGate;
  readonly localAssetProtocolHost?: NimiElectronShellFileProtocolHost;
  readonly webHost?: LocalDevelopmentWebHostDependencies;
}): Promise<DesktopElectronLocalDevelopmentHost> {
  const defaultDeveloperModeProbe = input.webHost?.readDeveloperModeStatus
    ? undefined
    : createNimiElectronDeveloperModeStatusProbe();
  const host = new ElectronLocalDevelopmentHost(
    input.control ?? createNimiElectronLocalDevelopmentControl(),
    path.resolve(input.homeDirectory),
    input.operationGate ?? createDesktopDataRootOperationGate(),
    undefined,
    input.onExecutorChanged,
    input.authorizeSystemEntryFocus,
    input.localAssetProtocolHost,
    {
      ...input.webHost,
      readDeveloperModeStatus: input.webHost?.readDeveloperModeStatus
        ?? (() => defaultDeveloperModeProbe!.probe()),
    },
    input.onRegistrationsChanged,
  );
  await host.start();
  return {
    commandHandlers: Object.fromEntries([...COMMANDS].map((command) => [
      command,
      (context: { readonly command: string; readonly payload: Readonly<Record<string, unknown>> }) => (
        host.invoke(context.command, context.payload)
      ),
    ])),
    shutdown: () => host.shutdown(),
    quitImpact: () => host.quitImpact(),
    resumeAfterFailedShutdown: () => host.resumeAfterFailedShutdown(),
    startRegistrationHandle: (registrationHandle, focusRunning) => host.startRegistrationHandle(registrationHandle, focusRunning),
    focusRunningRegistration: (selector, authorize) => host.focusRunningRegistration(selector, authorize),
    quiesceDataRoot: () => host.quiesceDataRoot(),
    hasActiveRuns: () => host.hasActiveRuns(),
    observeAccountProjection: (projection) => host.observeAccountProjection(projection),
  };
}

export class ElectronLocalDevelopmentHost {
  private readonly runs = new Map<string, RunContext>();
  private readonly webDevRuns = new Map<string, WebDevRunContext>();
  private readonly registrationSelectors = new Map<string, string>();
  private readonly webRegistrationSelectors = new Map<string, string>();
  private readonly pendingWebApprovals = new Map<string, PendingWebApprovalContext>();
  private readonly webApprovalStore: WebDevApprovalStore;
  private webHealthTimer: ReturnType<typeof setTimeout> | undefined;
  private webHealthTimerIntervalMs: number | undefined;
  private webHealthRefreshing = false;
  private readonly storefrontAssetGrants = new Map<string, Set<string>>();
  private readonly webStorefrontOwners = new Map<string, { handle: string; account: WebDevAccountSummary }>();
  private presentationRegistrations: ReturnType<NimiElectronLocalDevelopmentControl['listRegistrations']> | null = null;
  private readonly registrationRemovalSequences = new Map<string, number>();
  private readonly removingRegistrationHandles = new Set<string>();
  private registrationIntentSequence = 0;
  private launcherStartQueue: Promise<unknown> = Promise.resolve();
  private server: Server | undefined;
  private endpoint = '';
  private shutdownPromise: Promise<void> | undefined;
  private shutdownComplete = false;
  private closing = false;
  private readonly presencePublisher: DesktopElectronLocalDevelopmentPresencePublisher;
  // Only a caller that can read the owner-only presence file (the official
  // launcher, as this OS user) can present it; other local callers get 401.
  private readonly callerToken = randomBytes(32).toString('hex');

  constructor(
    private readonly control: NimiElectronLocalDevelopmentControl,
    homeDirectory: string,
    private readonly operationGate: DesktopDataRootOperationGate = createDesktopDataRootOperationGate(),
    private readonly launcherLeaseMs = LAUNCHER_LEASE_MS,
    private readonly onExecutorChanged?: (value: DesktopExecutorObservation) => void,
    private readonly authorizeSystemEntryFocus?: SystemEntryFocusAuthorization,
    private readonly localAssetProtocolHost?: NimiElectronShellFileProtocolHost,
    private readonly webHostDeps: LocalDevelopmentWebHostDependencies = {},
    private readonly onRegistrationsChanged?: () => void,
  ) {
    this.presencePublisher = createDesktopElectronLocalDevelopmentPresencePublisher({ homeDirectory });
    this.webApprovalStore = new WebDevApprovalStore(homeDirectory);
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => void this.handleHttp(request, response));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('local-development-supervisor-required');
    this.endpoint = `http://127.0.0.1:${address.port}`;
    try {
      await this.presencePublisher.start(this.endpoint, this.callerToken);
    } catch (error) {
      const server = this.server;
      this.server = undefined;
      this.endpoint = '';
      if (server) await closeHttpServer(server);
      throw error;
    }
  }

  async invoke(command: string, payload: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (!COMMANDS.has(command)) throw new Error('local-development-command-unavailable');
    if (command === 'local_development_runs_list') {
      await this.listRegistrations();
      const latestBySelector = new Map<string, RunContext>();
      for (const run of this.runs.values()) {
        const registrationOwnerHandle = run.registrationOwnerHandle ?? run.registrationHandle;
        if (!registrationOwnerHandle) continue;
        const selectorValue = [...this.registrationSelectors]
          .find(([, handle]) => handle === registrationOwnerHandle)?.[0];
        if (selectorValue) latestBySelector.set(selectorValue, run);
      }
      return [...latestBySelector].map(([selectorValue, run]) => projectRun(run.status, selectorValue));
    }
    if (command === 'local_development_registrations_list') return this.listRegistrations();
    if (command === 'local_development_web_runs_list') return this.listWebRuns();
    if (command === 'local_development_web_registrations_list') return this.listWebRegistrations();
    if (command === 'local_development_web_approvals_list') return this.listPendingWebApprovals();
    const exactPayload = exactNestedPayload(payload);
    if (command === 'local_development_registration_remove') return this.removeRegistration(exactPayload);
    if (command === 'local_development_registration_start') return this.startRegistration(exactPayload);
    if (command === 'local_development_registration_focus') return this.focusRegistration(exactPayload);
    if (command === 'local_development_project_readme') return this.readProjectReadme(exactPayload);
    if (command === 'local_development_project_icon') return this.readProjectIcon(exactPayload);
    if (command === 'local_development_project_storefront') return this.readProjectStorefront(exactPayload);
    if (command === 'local_development_web_storefront_close') {
      const key = selector(exact(exactPayload, ['selector']).selector, 'dev-project');
      if (this.webStorefrontOwners.has(key)) await this.revokeStorefrontAssetGrants(key);
      return null;
    }
    if (command === 'local_development_web_run_stop') return this.stopWebRunCommand(exactPayload);
    if (command === 'local_development_web_registration_remove') return this.removeWebRegistration(exactPayload);
    if (command === 'local_development_web_approval_resolve') return this.resolvePendingWebApproval(exactPayload);
    if (command === 'local_development_tunnel_binding_resolve') return this.resolveTunnelBinding(exactPayload);
    return this.stopRegistrationRun(exactPayload);
  }

  // @nimi-authority: rule.nimi.desktop.bridge-ipc.r022
  async startRegistrationHandle(registrationHandle: string, focusRunning = true): Promise<boolean> {
    if (this.closing) throw new Error('local-development-owner-closing');
    if (!/^[0-9a-f]{64}$/u.test(registrationHandle)) return false;
    // Reuse and focus only the exact supervised source; pending launches keep
    // waiting for their own handler without starting a second Host.
    const running = [...this.runs.values()].find((run) => (
      !run.stopped
      && run.registrationHandle === registrationHandle
      && (run.status.retryable || !RESTARTABLE_RUN_STATES.has(run.status.state))
    ));
    if (running) {
      if (focusRunning && running.status.state === 'running') await this.control.focusHost(running.supervisorRunId);
      return true;
    }
    const registration = (await this.control.listRegistrations())
      .find((candidate) => candidate.registrationHandle === registrationHandle);
    if (!registration || registration.project.shell !== 'electron') return false;
    try {
      await this.startIntent(
        registration.project.appId,
        registration.project.canonicalProjectRoot,
        registration.project.shell,
        undefined,
        'activity',
        registrationHandle,
      );
    } catch (error) {
      // A conflicting registration or renderer belongs to another source.
      if (error instanceof Error && (error.message === 'local-development-registration-unavailable'
        || error.message === 'local-development-dev-server-port-in-use')) return false;
      throw error;
    }
    return true;
  }

  quitImpact(): readonly string[] {
    return [
      ...[...this.runs.values()]
        .filter(run => !run.stopped || !run.stoppedCleanupComplete)
        .map(run => run.status.displayName),
      ...[...this.webDevRuns.values()]
        .filter(run => !run.stopped)
        .map(run => run.displayName),
    ];
  }

  observeAccountProjection(projection: WebDevAccountStatusInput | null): void {
    const active = extractActiveWebDevAccount(projection);
    for (const [key, { account }] of this.webStorefrontOwners) {
      if (active?.accountId !== account.accountId || active.accountGeneration !== account.accountGeneration
        || active.realmEnvironmentId !== account.realmEnvironmentId) void this.revokeStorefrontAssetGrants(key);
    }
    for (const pending of [...this.pendingWebApprovals.values()]) {
      if (!active
        || active.realmEnvironmentId !== pending.realmEnvironmentId
        || active.accountId !== pending.accountId
        || active.accountGeneration !== pending.accountGeneration) {
        pending.settle(false);
      }
    }
  }

  async resumeAfterFailedShutdown(): Promise<void> {
    if (this.shutdownPromise) await this.shutdownPromise.catch(() => undefined);
    // Preserve surviving run ownership. Recovery never restarts stopped Apps.
    if (!this.server?.listening) await this.start();
    this.shutdownComplete = false;
    this.closing = false;
  }

  // @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007h
  // Called by the data-root handoff while it already holds the operation gate:
  // stopping never enters the gate, so it cannot wait on queued launches, and
  // a queued launch observes its stopped run instead of starting a host.
  async quiesceDataRoot(): Promise<void> {
    this.rejectAllPendingWebApprovals();
    const failures: unknown[] = [];
    const stopped = await Promise.allSettled([
      ...[...this.runs.values()].map((run) => this.stopRun(run, 'stopped')),
      ...[...this.webDevRuns.values()].map((run) => this.stopWebRun(run)),
    ]);
    for (const result of stopped) {
      if (result.status === 'rejected') failures.push(result.reason);
    }
    if (failures.length > 0) throw new AggregateError(failures, 'local-development-data-root-quiesce-failed');
  }

  /** Whether any run is building, launching, running or still cleaning up. */
  hasActiveRuns(): boolean {
    return [...this.runs.values()].some((run) => (
      run.stopped ? !run.stoppedCleanupComplete : !isIdleRetainedRun(run)
    )) || [...this.webDevRuns.values()].some((run) => !run.stopped);
  }

  shutdown(): Promise<void> {
    this.closing = true;
    if (this.shutdownComplete) return Promise.resolve();
    if (this.shutdownPromise) return this.shutdownPromise;
    const attempt = this.performShutdown()
      .then(() => {
        this.shutdownComplete = true;
      })
      .finally(() => {
        if (this.shutdownPromise === attempt) {
          this.shutdownPromise = undefined;
        }
      });
    this.shutdownPromise = attempt;
    return attempt;
  }

  private async performShutdown(): Promise<void> {
    this.rejectAllPendingWebApprovals();
    if (this.webHealthTimer) clearTimeout(this.webHealthTimer);
    this.webHealthTimer = undefined;
    this.webHealthTimerIntervalMs = undefined;
    const failures: unknown[] = [];
    const stopped = await Promise.allSettled([
      ...[...this.runs.values()].map(async (run) => {
        // An explicit Stop may already be releasing Runtime metadata. Wait for
        // that attempt, then apply quit's narrower policy with fresh process
        // cleanup; its failure is not evidence that owned children survived.
        if (run.stopPromise) await run.stopPromise.catch(() => undefined);
        await this.stopRun(run, 'stopped', 'quit-after-process-exit');
      }),
      ...[...this.webDevRuns.values()].map(async (run) => {
        if (run.stopPromise) await run.stopPromise.catch(() => undefined);
        try {
          await this.stopWebRun(run);
        } catch (error) {
          const code = reason(error);
          if (!isLocalDevelopmentRuntimeTransportFailure(code)) throw error;
          process.stderr.write(`[local-development-shutdown] stage=web-run-release code=${code}\n`);
        }
      }),
    ]);
    for (const result of stopped) {
      if (result.status === 'rejected') failures.push(result.reason);
    }
    try {
      if (this.server) await closeHttpServer(this.server);
    } catch (error) {
      failures.push(error);
    }
    this.server = undefined;
    try {
      await this.presencePublisher.shutdown();
    } catch (error) {
      failures.push(error);
    }
    for (const selectorValue of [...this.storefrontAssetGrants.keys()]) {
      await this.revokeStorefrontAssetGrants(selectorValue);
    }
    if (failures.length > 0) throw new AggregateError(failures, 'local-development-supervisor-shutdown-failed');
  }

  private callerPresentedToken(header: string | undefined): boolean {
    const presented = /^Bearer ([0-9a-f]{64})$/u.exec(header ?? '')?.[1];
    return presented !== undefined
      && timingSafeEqual(Buffer.from(presented, 'utf8'), Buffer.from(this.callerToken, 'utf8'));
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.callerPresentedToken(request.headers.authorization)) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        status: 'error',
        reasonCode: 'local-development-caller-unverified',
        actionHint: 'use_official_nimi_app_dev_launcher',
      }));
      return;
    }
    try {
      if (request.method !== 'POST'
        || request.headers.origin !== undefined
        || request.headers.referer !== undefined
        || !String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        return json(response, { status: 'error', reasonCode: 'local-development-intent-invalid', actionHint: 'use_official_nimi_app_dev_launcher' });
      }
      const maxBodyBytes = request.url === '/v1/web/connect'
        ? LOCAL_DEVELOPMENT_WEB_CONNECT_MAX_BYTES
        : undefined;
      const body = await readJsonBody(request, maxBodyBytes);
      if (request.url === '/v1/web/start') {
        const value = exact(body, ['appId', 'origin', 'projectRoot', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const started = await this.startWebRun(
          text(value.appId),
          text(value.projectRoot),
          parseWebDevOrigin(value.origin),
        );
        return json(response, { status: 'ok', ...started });
      }
      if (request.url === '/v1/web/status') {
        const value = exact(body, ['runId', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const status = await this.statusWebRun(selector(value.runId, 'dev-run'));
        return json(response, { status: 'ok', ...status });
      }
      if (request.url === '/v1/web/connect') {
        const value = exact(body, ['expectedAccountId', 'expectedAccountGeneration', 'offerSdp', 'origin', 'runId', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const connected = await this.connectWebPeer(
          selector(value.runId, 'dev-run'),
          parseWebDevOrigin(value.origin),
          parseWebDevOfferSdp(value.offerSdp),
          text(value.expectedAccountId),
          text(value.expectedAccountGeneration),
        );
        return json(response, { status: 'ok', ...connected });
      }
      if (request.url === '/v1/web/disconnect') {
        const value = exact(body, ['connectionIds', 'runId', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const disconnected = await this.disconnectWebPeers(
          selector(value.runId, 'dev-run'),
          parseWebDevConnectionIds(value.connectionIds),
        );
        return json(response, { status: 'ok', ...disconnected });
      }
      if (request.url === '/v1/web/stop') {
        const value = exact(body, ['runId', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        await this.stopWebRunById(selector(value.runId, 'dev-run'));
        return json(response, { status: 'ok', stopped: true });
      }
      if (request.url === '/v1/registrations') {
        const value = exact(body, ['appId', 'projectRoot', 'schemaVersion', 'shell']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const registrations = await this.listLauncherRegistrations(text(value.appId), text(value.projectRoot), text(value.shell));
        return json(response, { status: 'ok', registrations });
      }
      if (request.url === '/v1/start') {
        const hasCdpPort = Object.prototype.hasOwnProperty.call(body, 'cdpPort');
        const hasRegistrationSelector = Object.prototype.hasOwnProperty.call(body, 'registrationSelector');
        const hasNewRegistration = Object.prototype.hasOwnProperty.call(body, 'newRegistration');
        const value = exact(
          body,
          ['appId', 'projectRoot', 'schemaVersion', 'shell', ...(hasCdpPort ? ['cdpPort'] : []), ...(hasRegistrationSelector ? ['registrationSelector'] : []), ...(hasNewRegistration ? ['newRegistration'] : [])],
        );
        if (value.schemaVersion !== 1 || (hasNewRegistration && (value.newRegistration !== true || hasRegistrationSelector))) throw new Error('local-development-intent-invalid');
        const run = hasRegistrationSelector ? await this.resumeIntent(
          selector(value.registrationSelector, 'dev-project'),
          text(value.appId), text(value.projectRoot), text(value.shell),
          hasCdpPort ? cdpPort(value.cdpPort) : undefined,
        ) : await this.startLauncherIntent(
          text(value.appId),
          text(value.projectRoot),
          text(value.shell),
          hasCdpPort ? cdpPort(value.cdpPort) : undefined,
        );
        return json(response, { status: 'ok', run });
      }
      if (request.url === '/v1/status' || request.url === '/v1/cancel') {
        const value = exact(body, ['runId', 'schemaVersion']);
        if (value.schemaVersion !== 1) throw new Error('local-development-intent-invalid');
        const run = this.runs.get(selector(value.runId, 'dev-run'));
        if (!run) throw new Error('local-development-run-not-found');
        if (request.url === '/v1/cancel') await this.stopRun(run, 'stopped');
        else this.touchLauncherLease(run);
        return json(response, { status: 'ok', run: run.status });
      }
      json(response, { status: 'error', reasonCode: 'local-development-intent-invalid', actionHint: 'use_official_nimi_app_dev_launcher' });
    } catch (error) {
      json(response, {
        status: 'error',
        reasonCode: reason(error),
        ...(error instanceof LocalDevelopmentWebError && error.message !== error.reasonCode ? { message: error.message } : {}),
        actionHint: 'use_official_nimi_app_dev_launcher',
      });
    }
  }

  private async listLauncherRegistrations(appId: string, projectRoot: string, shell: string): Promise<RendererRegistration[]> {
    if (shell !== 'electron') throw new Error('local-development-platform-unsupported');
    return (await this.listRegistrations()).filter((row) => row.appId === appId
      && comparableCanonicalProjectPath(row.canonicalProjectRoot) === comparableCanonicalProjectPath(projectRoot));
  }

  // Paths only diagnose a conflict. Runtime still owns registration and subject selection.
  private async checkLaunchProject(appId: string, projectRoot: string, shell: string): Promise<void> {
    const root = comparableCanonicalProjectPath(projectRoot);
    for (const { project } of await this.control.listRegistrations()) {
      if (project.appId !== appId) continue;
      if (comparableCanonicalProjectPath(project.canonicalProjectRoot) !== root) {
        const code = 'local-development-project-already-registered';
        if (shell === 'web') {
          throw new LocalDevelopmentWebError(code, undefined,
            'Run from the registered project folder. To switch folders, remove the previous development registration in Nimi Home first.');
        }
        throw new Error(code);
      }
      if (shell === 'electron' && project.shell === shell) {
        throw new Error('local-development-registration-selection-required');
      }
    }
  }

  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018a
  private startLauncherIntent(appId: string, projectRoot: string, shell: string, requestedCdpPort?: number): Promise<RunStatus> {
    const start = this.launcherStartQueue.then(async () => {
      await this.checkLaunchProject(appId, projectRoot, shell);
      if ([...this.runs.values()].some((run) => !run.stopped
        && run.plan.appId === appId
        && (run.plan.shell ?? run.status.shell) === shell
        && comparableCanonicalProjectPath(run.plan.projectRoot) === comparableCanonicalProjectPath(projectRoot))) {
        throw new Error('local-development-registration-selection-required');
      }
      return this.startIntent(appId, projectRoot, shell, requestedCdpPort);
    });
    this.launcherStartQueue = start.catch(() => undefined);
    return start;
  }

  // @nimi-authority: rule.nimi.runtime.app-surface.r052
  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018a
  private async resumeIntent(selectorValue: string, appId: string, projectRoot: string, shell: string, requestedCdpPort?: number): Promise<RunStatus> {
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    const registration = (await this.control.listRegistrations()).find((row) => row.registrationHandle === registrationHandle);
    if (!registration || registration.project.shell !== 'electron') throw new Error('local-development-registration-not-found');
    if (shell !== 'electron' || registration.project.appId !== appId
      || comparableCanonicalProjectPath(registration.project.canonicalProjectRoot) !== comparableCanonicalProjectPath(projectRoot)) {
      throw new Error('local-development-project-changed');
    }
    return this.startIntent(appId, registration.project.canonicalProjectRoot, shell, requestedCdpPort, 'launcher', registrationHandle);
  }

  private async startIntent(
    appId: string,
    projectRoot: string,
    shell: string,
    requestedCdpPort?: number,
    origin: LaunchOrigin = 'launcher',
    existingRegistrationHandle?: string,
  ): Promise<RunStatus> {
    if (this.closing) throw new Error('local-development-owner-closing');
    const developerModeRevision = await this.developmentLaunchRevision();
    if (developerModeRevision === null) throw new Error('local-app-developer-mode-disabled');
    let plan: ElectronLocalDevelopmentPlan;
    try {
      plan = await resolveElectronLocalDevelopmentPlan(projectRoot, appId, shell);
    } catch (error) {
      if (error instanceof ElectronLocalDevelopmentPlanError) throw error;
      throw new Error('local-development-project-changed', { cause: error });
    }
    if (this.closing) throw new Error('local-development-owner-closing');
    // Stop marks a run inactive before its Host, renderer and Runtime lease
    // have finished closing. A new intent for that project must not overlap
    // the old cleanup or reuse its renderer while it is being terminated.
    for (const candidate of this.runs.values()) {
      if (candidate.plan.appId === plan.appId
        && (candidate.plan.shell ?? candidate.status.shell) === (plan.shell ?? 'electron')
        && comparableCanonicalProjectPath(candidate.plan.projectRoot) === comparableCanonicalProjectPath(plan.projectRoot)
        && candidate.stopped
        && (!candidate.stoppedCleanupComplete || candidate.pendingEndRunRegistrationHandle)) {
        await this.stopRun(candidate, 'stopped');
      }
    }
    if (this.closing) throw new Error('local-development-owner-closing');
    return this.admitRun(plan, requestedCdpPort, origin, existingRegistrationHandle, developerModeRevision);
  }

  // Check availability and reserve the preparing run without yielding to another launch.
  private admitRun(
    plan: ElectronLocalDevelopmentPlan,
    requestedCdpPort: number | undefined,
    origin: LaunchOrigin,
    existingRegistrationHandle: string | undefined,
    developerModeRevision: number,
  ): RunStatus {
    const activeRuns = [...this.runs.values()].filter((candidate) => (
      !candidate.stopped
      && (
        candidate.status.retryable
        || !RESTARTABLE_RUN_STATES.has(candidate.status.state)
      )
    ));
    // A CLI run may have claimed this exact source while its manifest was
    // being resolved. Activity requests never replace its lease or CDP port.
    if (origin === 'activity' && existingRegistrationHandle !== undefined) {
      const active = activeRuns.find(candidate => candidate.registrationHandle === existingRegistrationHandle);
      if (active) return active.status;
    }
    const desktopManaged = origin !== 'launcher';
    const existing = activeRuns.find((candidate) => sameLocalDevelopmentPlan(candidate.plan, plan));
    if (existing) {
      if (existingRegistrationHandle !== undefined
        && existing.registrationHandle !== existingRegistrationHandle) {
        throw new Error('local-development-registration-unavailable');
      }
      if (existing.requestedCdpPort !== requestedCdpPort) {
        throw new Error('local-development-cdp-configuration-conflict');
      }
      if (desktopManaged) {
        existing.desktopManaged = true;
        this.clearLauncherLease(existing);
      } else {
        this.touchLauncherLease(existing);
      }
      return existing.status;
    }
    const endpoint = localDevelopmentRendererEndpoint(plan.rendererOrigin);
    if (activeRuns.some((candidate) => {
      const other = localDevelopmentRendererEndpoint(candidate.plan.rendererOrigin);
      return endpoint.host === other.host && endpoint.port === other.port;
    })) {
      throw new Error('local-development-dev-server-port-in-use');
    }
    if (requestedCdpPort !== undefined && requestedCdpPort !== 0
      && activeRuns.some((candidate) => candidate.cdpPort === requestedCdpPort)) {
      throw new Error('local-development-cdp-port-in-use');
    }
    const runId = randomSelector('dev-run');
    const run: RunContext = {
      onExecutorChanged: this.onExecutorChanged,
      onRunStateChanged: this.onRegistrationsChanged,
      intentSequence: ++this.registrationIntentSequence,
      developerModeRevision,
      plan,
      requestedCdpPort,
      cdpPort: requestedCdpPort === 0 ? undefined : requestedCdpPort,
      supervisorRunId: randomIdentifier(),
      desktopManaged,
      ...(existingRegistrationHandle === undefined ? {} : {
        registrationOwnerHandle: existingRegistrationHandle,
        registrationHandle: existingRegistrationHandle,
      }),
      stopped: false,
      stoppedCleanupComplete: false,
      tearingDown: false,
      supervising: false,
      rebuilding: false,
      rebuildRequested: false,
      refreshingRegistration: false,
      recoveringRuntimeTransport: false,
      status: {
        schemaVersion: 1,
        runId,
        state: 'preparing',
        appId: plan.appId,
        displayName: plan.displayName,
        canonicalProjectRoot: plan.projectRoot,
        shell: 'electron',
        rendererOrigin: plan.rendererOrigin,
        message: 'Validating project with Nimi Runtime',
        retryable: false,
        hostGeneration: 0,
        ...(requestedCdpPort === undefined || requestedCdpPort === 0
          ? {}
          : { cdpPort: requestedCdpPort }),
        logSequence: 0,
        logs: [],
      },
    };
    this.runs.set(runId, run);
    if (!desktopManaged) this.touchLauncherLease(run);
    if (existingRegistrationHandle !== undefined) {
      this.onRegistrationsChanged?.();
      this.startSupervisor(run);
      return run.status;
    }
    // Registration can outlive the launcher's short loopback request timeout.
    // Keep the one in-flight operation attached to this preparing run; an
    // ambiguous failure never retries without an owner-issued exact handle.
    void this.resolveRegistration(run).catch((error) => {
      if (run.stopped) return;
      const code = reason(error);
      setRunState(
        run,
        resolveLocalDevelopmentRegistrationFailureState(code),
        localDevelopmentFailureMessage(code),
        code,
        false,
      );
    });
    return run.status;
  }

  private async resolveRegistration(run: RunContext): Promise<void> {
    if (run.stopped) return;
    let registration: NimiElectronLocalDevelopmentRegistration;
    try {
      registration = await this.control.register({
        expectedAppId: run.plan.appId,
        projectRoot: run.plan.projectRoot,
        shell: 'electron',
        supervisorRunId: run.supervisorRunId,
      });
    } catch (error) {
      const code = reason(error);
      setRunState(
        run,
        resolveLocalDevelopmentRegistrationFailureState(code),
        localDevelopmentFailureMessage(code),
        code,
        false,
      );
      return;
    }
    this.onRegistrationsChanged?.();
    const removalSequence = this.registrationRemovalSequences.get(registration.registrationHandle);
    if (run.stopped || (removalSequence !== undefined && run.intentSequence <= removalSequence)) {
      run.registrationOwnerHandle = registration.registrationHandle;
      run.pendingEndRunRegistrationHandle = registration.registrationHandle;
      run.stoppedCleanupComplete = false;
      await this.stopRun(run, 'stopped');
      if (run.pendingEndRunRegistrationHandle) {
        run.stoppedCleanupComplete = false;
        await this.stopRun(run, 'stopped');
      }
      return;
    }
    if (!sameLocalDevelopmentProject(registration, run.plan)) {
      setRunState(run, 'project-changed', 'local-development-project-changed', 'local-development-project-changed', false);
      return;
    }
    run.registrationOwnerHandle = registration.registrationHandle;
    run.registrationHandle = registration.registrationHandle;
    this.startSupervisor(run);
  }

  private async listRegistrations(): Promise<RendererRegistration[]> {
    const rows = (await this.control.listRegistrations())
      .filter((registration) => registration.project.shell === 'electron');
    const currentHandles = new Set(rows.map((registration) => registration.registrationHandle));
    for (const [selectorValue, handle] of this.registrationSelectors) {
      if (!currentHandles.has(handle)) this.registrationSelectors.delete(selectorValue);
    }
    return Promise.all(rows.map(async (registration) => {
      let selectorValue = [...this.registrationSelectors]
        .find(([, handle]) => handle === registration.registrationHandle)?.[0];
      selectorValue ??= randomSelector('dev-project');
      this.registrationSelectors.set(selectorValue, registration.registrationHandle);
      // An unreadable project must still be removable by its original selector.
      const refs = await readElectronCapabilityContractRefs(registration.project.canonicalManifestPath).catch(() => null);
      return projectRegistration(selectorValue, registration, refs);
    }));
  }

  // The App introduction is presentation content for the Apps detail surface,
  // never runnable truth; reads stay bounded and inside the registered root.
  private async projectManifest(projectRoot: string, expectedAppId?: string): Promise<{
    readonly metadata: Record<string, unknown>;
    readonly locales: Record<string, unknown> | undefined;
  }> {
    const file = await open(path.join(projectRoot, 'nimi.app.yaml'), 'r');
    let source: string;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('local-development-metadata-too-large');
      source = new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile());
    } finally { await file.close(); }
    const parsed = parseYaml(source) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('local-development-project-changed');
    }
    const document = parsed as Record<string, unknown>;
    if (document.schema_version !== 2) {
      throw new Error('local-development-project-changed');
    }
    for (const retiredKey of ['display_name', 'appId', 'displayName', 'ai_config_ui', 'capability_contract_refs', 'platform']) {
      if (Object.hasOwn(document, retiredKey)) {
        throw new Error('local-development-project-changed');
      }
    }
    if (expectedAppId && document.app_id !== expectedAppId) throw new Error('local-development-project-changed');
    return {
      metadata: document.metadata && typeof document.metadata === 'object' && !Array.isArray(document.metadata)
        ? document.metadata as Record<string, unknown>
        : {},
      locales: document.locales && typeof document.locales === 'object' && !Array.isArray(document.locales)
        ? document.locales as Record<string, unknown>
        : undefined,
    };
  }

  private async projectMetadata(projectRoot: string, expectedAppId?: string): Promise<Record<string, unknown>> {
    return (await this.projectManifest(projectRoot, expectedAppId)).metadata;
  }

  private projectResourceName(value: unknown): string | null {
    if (typeof value !== 'string' || !value || path.isAbsolute(value) || value.includes('\\') || value.split('/').some((part) => !part || part === '.' || part === '..')) return null;
    return value;
  }

  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042d
  private async readProjectReadme(payload: Readonly<Record<string, unknown>>): Promise<{
    readonly selector: string; readonly content: string | null; readonly fileName: string | null; readonly summary: string | null; readonly truncated: boolean;
  }> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const projectRoot = await this.registeredProjectRoot(selectorValue);
    const { metadata, locales: manifestLocales } = await this.projectManifest(projectRoot);
    const enLocale = manifestLocales?.en && typeof manifestLocales.en === 'object' && !Array.isArray(manifestLocales.en)
      ? manifestLocales.en as Record<string, unknown>
      : undefined;
    const rawSummary = typeof enLocale?.summary === 'string' ? enLocale.summary : undefined;
    const summary = typeof rawSummary === 'string' && rawSummary.trim() && [...rawSummary].length <= 280 ? rawSummary : null;
    if (Object.hasOwn(metadata, 'readme')) throw new Error('metadata.readme is not supported; use root NIMI_APP.md');
    const fileName = 'NIMI_APP.md';
    try {
      if (!(await lstat(path.join(projectRoot, fileName))).isFile()) throw new Error('NIMI_APP.md must be a regular file');
      const handle = await open(path.join(projectRoot, fileName), 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new Error('local-development-readme-invalid');
        const buffer = Buffer.alloc(Math.min(stat.size, PROJECT_README_MAX_BYTES + 1));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const truncated = bytesRead > PROJECT_README_MAX_BYTES;
        const content = new TextDecoder('utf-8', { fatal: true }).decode(
          buffer.subarray(0, Math.min(bytesRead, PROJECT_README_MAX_BYTES)), { stream: truncated },
        );
        if (!content.trim() || content.includes('\0')) throw new Error('NIMI_APP.md must contain a nonempty App introduction');
        return { selector: selectorValue, content, fileName, summary, truncated };
      } finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new Error('NIMI_APP.md is missing from the App project root', { cause: error });
    }
  }

  // Declared artwork is presentation content, never runnable or admission truth.
  private async readProjectIcon(payload: Readonly<Record<string, unknown>>): Promise<{
    readonly selector: string; readonly iconDataUrl: string | null;
  }> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const projectRoot = await this.registeredProjectRoot(selectorValue);
    const metadata = await this.projectMetadata(projectRoot);
    const iconName = this.projectResourceName(metadata.icon);
    if (!iconName) return { selector: selectorValue, iconDataUrl: null };
    try {
      const handle = await open(path.join(projectRoot, iconName), 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > PROJECT_ICON_MAX_BYTES) throw new Error('local-development-icon-invalid');
        const content = await handle.readFile();
        if (!content.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) throw new Error('local-development-icon-invalid');
        if (content.length < 33 || content.readUInt32BE(8) !== 13 || content.toString('ascii', 12, 16) !== 'IHDR') throw new Error('local-development-icon-invalid');
        const width = content.readUInt32BE(16);
        if (width < 128 || width > 1024 || width !== content.readUInt32BE(20)) throw new Error('local-development-icon-invalid');
        const decoded = PNG.sync.read(content, { checkCRC: true });
        if (!decoded.data.some((value: number, index: number) => index % 4 === 3 && value !== 0)) throw new Error('local-development-icon-invalid');
        return { selector: selectorValue, iconDataUrl: `data:image/png;base64,${content.toString('base64')}` };
      } finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { selector: selectorValue, iconDataUrl: null };
    }
  }

  private async revokeStorefrontAssetGrants(selectorValue: string, retain: ReadonlySet<string> = new Set()): Promise<void> {
    if (retain.size === 0 && this.webStorefrontOwners.delete(selectorValue)) this.clearWebHealthTimerIfIdle();
    const previous = this.storefrontAssetGrants.get(selectorValue);
    if (!previous) return;
    if (retain.size === 0) {
      this.storefrontAssetGrants.delete(selectorValue);
    } else {
      this.storefrontAssetGrants.set(selectorValue, new Set(retain));
    }
    if (!this.localAssetProtocolHost) return;
    for (const filePath of previous) {
      if (retain.has(filePath)) continue;
      let stillReferenced = false;
      for (const [otherSelector, granted] of this.storefrontAssetGrants) {
        if (otherSelector !== selectorValue && granted.has(filePath)) {
          stillReferenced = true;
          break;
        }
      }
      if (!stillReferenced) {
        await this.localAssetProtocolHost.unregisterReadableFile?.(filePath).catch(() => undefined);
      }
    }
  }

  private async grantProjectStorefrontImage(
    projectRealRoot: string,
    relativeValue: unknown,
    nextGrants: Set<string>,
    maxBytes = PROJECT_STOREFRONT_IMAGE_MAX_BYTES,
  ): Promise<{ url: string; canonical: string } | null> {
    if (!this.localAssetProtocolHost) return null;
    const relative = this.projectResourceName(relativeValue);
    if (!relative || !/\.(?:webp|png)$/iu.test(relative)) return null;
    const candidatePath = path.join(projectRealRoot, relative);
    try {
      const stat = await lstat(candidatePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maxBytes) return null;
      const realFile = await realpath(candidatePath);
      const rel = path.relative(projectRealRoot, realFile);
      if (!rel || rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) return null;
      const canonical = await this.localAssetProtocolHost.registerReadableFile(realFile, 'external');
      nextGrants.add(canonical);
      return { url: this.localAssetProtocolHost.resolveLocalAssetUrl(canonical), canonical };
    } catch {
      return null;
    }
  }

  private async readProjectLocalizedMarkdown(projectRealRoot: string, relativeValue: unknown): Promise<string | null | undefined> {
    const relative = this.projectResourceName(relativeValue);
    if (!relative) return null;
    const candidatePath = path.join(projectRealRoot, relative);
    try {
      const stat = await lstat(candidatePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > PROJECT_README_MAX_BYTES) return null;
      const realFile = await realpath(candidatePath);
      const rel = path.relative(projectRealRoot, realFile);
      if (!rel || rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) return null;
      const bytes = await readFile(realFile);
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return content.trim() && !content.includes('\0') ? content : null;
    } catch (error) {
      // A missing optional translation may use the canonical introduction.
      // An unreadable or malformed file is an error for that language.
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
    }
  }

  // Loose developer-mode storefront preview using the existing local shell file protocol.
  // Production validation remains owned by `nimi-app check` and `pack`.
  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c
  private async readProjectStorefront(payload: Readonly<Record<string, unknown>>): Promise<{
    readonly selector: string;
    readonly storefront: {
      readonly preview?: LocalStorefrontPreviewResult;
      readonly previewError?: string;
      readonly category: string;
      readonly defaultLocale: string;
      readonly locales: readonly {
        readonly locale: string;
        readonly displayName: string;
        readonly summary: string;
        readonly tags: readonly string[];
        readonly highlights: readonly { readonly title: string; readonly description: string }[];
        readonly introductionMarkdown?: string | null;
      }[];
      readonly cover: {
        readonly defaultUrl: string | null;
        readonly localeUrls: Readonly<Record<string, string>>;
      } | null;
      readonly gallery: readonly {
        readonly id: string;
        readonly defaultUrl: string | null;
        readonly localeUrls: Readonly<Record<string, string>>;
        readonly caption: Readonly<Record<string, string>>;
      }[];
    } | null;
  }> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const selectors = this.webRegistrationSelectors.has(selectorValue) ? this.webRegistrationSelectors : this.registrationSelectors;
    const expectedHandle = selectors.get(selectorValue);
    if (!expectedHandle || this.removingRegistrationHandles.has(expectedHandle)) {
      throw new Error('local-development-registration-not-found');
    }
    const expectedRemovalSequence = this.registrationRemovalSequences.get(expectedHandle) ?? 0;
    const isStillCurrent = (): boolean => (
      !this.closing
      && !this.removingRegistrationHandles.has(expectedHandle)
      && selectors.get(selectorValue) === expectedHandle
      && (this.registrationRemovalSequences.get(expectedHandle) ?? 0) === expectedRemovalSequence
    );
    const webOwner = selectors === this.webRegistrationSelectors
      ? await this.webStorefrontOwner(selectorValue, expectedHandle)
      : null;
    const projectRoot = webOwner?.project.canonicalProjectRoot ?? await this.registeredProjectRoot(selectorValue);
    const projectRealRoot = await realpath(projectRoot);
    const { metadata, locales: manifestLocales } = await this.projectManifest(projectRoot, webOwner?.project.appId);
    const raw = metadata.storefront;
    const declared = raw && typeof raw === 'object' && !Array.isArray(raw);
    // Localized App information belongs to the project. It is also
    // available to Desktop Apps that do not publish a Store presentation.
    if (!declared && (webOwner || !Object.keys(manifestLocales ?? {}).some(lang => lang !== 'en'))) {
      if (isStillCurrent()) await this.revokeStorefrontAssetGrants(selectorValue);
      return { selector: selectorValue, storefront: null };
    }
    const record = declared ? raw as Record<string, unknown> : {};
    if (declared && record.schema_version !== 2) {
      if (isStillCurrent()) await this.revokeStorefrontAssetGrants(selectorValue);
      throw new Error('local-development-storefront-schema-v2-required');
    }
    const category = typeof record.primary_genre === 'string' ? record.primary_genre.trim() : '';
    const defaultLocale = typeof record.default_locale === 'string' && record.default_locale.trim()
      ? record.default_locale.trim()
      : 'en';
    const nextGrants = new Set<string>();
    const discardPendingGrants = async () => {
      if (this.localAssetProtocolHost) {
        for (const filePath of nextGrants) {
          let stillReferenced = false;
          for (const [, granted] of this.storefrontAssetGrants) {
            if (granted.has(filePath)) {
              stillReferenced = true;
              break;
            }
          }
          if (!stillReferenced) {
            await this.localAssetProtocolHost.unregisterReadableFile?.(filePath).catch(() => undefined);
          }
        }
      }
    };
    let preview: LocalStorefrontPreviewResult | undefined;
    let previewError: string | undefined;
    if (record.media) {
      try {
        const sharp = (await import('sharp')).default;
        preview = await localStorefrontPreview(raw, metadata.icon, {
          introduction: async (file) => (await this.readProjectLocalizedMarkdown(projectRealRoot, file)) ?? null,
          image: async (file, limit) => {
            const grant = await this.grantProjectStorefrontImage(projectRealRoot, file, nextGrants, limit);
            if (!grant) throw new Error('Local storefront image is unavailable: ' + file);
            const bytes = await readFile(grant.canonical);
            if (bytes.length > limit) throw new Error('Local storefront image exceeds its byte limit: ' + file);
            // Reading from a buffer lets authors replace their Windows source artwork while the preview is open.
            const image = await sharp(bytes, { limitInputPixels: 2560 * 2000 }).metadata();
            if (!image.width || !image.height || !['png','webp'].includes(image.format) || (image.pages ?? 1) > 1) throw new Error('Invalid local storefront image: ' + file);
            return {url: grant.url,width:image.width,height:image.height,media_type:image.format === 'png' ? 'image/png' : 'image/webp'};
          },
        }, manifestLocales);
      } catch (err) {
        await discardPendingGrants();
        nextGrants.clear();
        previewError = err instanceof Error && err.message.trim() ? err.message.trim() : 'Local storefront preview failed';
      }
    }

    const topLevelTags = Array.isArray(record.tag_ids)
      ? record.tag_ids.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 6)
      : [];
    const locales: {
      readonly locale: string;
      readonly displayName: string;
      readonly summary: string;
      readonly tags: readonly string[];
      readonly highlights: readonly { readonly title: string; readonly description: string }[];
      readonly introductionMarkdown?: string | null;
    }[] = [];
    const storeLocales = record.locales && typeof record.locales === 'object' && !Array.isArray(record.locales)
      ? record.locales as Record<string, unknown> : {};
    const languages = new Set(Object.keys(storeLocales));
    if (!webOwner) for (const locale of Object.keys(manifestLocales ?? {})) languages.add(locale);
    for (const locale of languages) {
      if (locales.length >= 16) break;
      if (locale.length > 16 || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(locale)) continue;
      const rawEntry = storeLocales[locale];
      const entry = rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)
        ? rawEntry as Record<string, unknown> : {};
      const entryTags = Array.isArray(entry.tags)
        ? entry.tags.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 5)
        : [];
      const tags = entryTags.length > 0 ? entryTags : topLevelTags;
      const highlights = Array.isArray(entry.highlights)
        ? entry.highlights
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
          .map((item) => ({
            title: typeof item.title === 'string' ? item.title.trim() : '',
            description: typeof item.description === 'string' ? item.description.trim() : '',
          }))
          .filter((item) => item.title.length > 0 && item.description.length > 0)
          .slice(0, 4)
        : [];
      const introduction = preview?.locales[locale]?.introduction_markdown ??
        (locale === 'en' ? undefined : await this.readProjectLocalizedMarkdown(projectRealRoot, 'NIMI_APP.' + locale + '.md'));
      const topLocaleRaw = manifestLocales?.[locale];
      const topLocale = topLocaleRaw && typeof topLocaleRaw === 'object' && !Array.isArray(topLocaleRaw)
        ? topLocaleRaw as Record<string, unknown>
        : undefined;
      const rawDisplayName = preview?.locales[locale]?.display_name ?? topLocale?.display_name;
      const rawLocaleSummary = preview?.locales[locale]?.summary ?? topLocale?.summary;
      locales.push({
        locale,
        displayName: locale !== defaultLocale && typeof rawDisplayName === 'string' ? rawDisplayName.trim() : '',
        summary: locale !== defaultLocale && typeof rawLocaleSummary === 'string' ? rawLocaleSummary.trim() : '',
        tags,
        highlights,
        introductionMarkdown: locale !== 'en' && Object.hasOwn(storeLocales, locale) ? introduction ?? null : introduction,
      });
    }

    const cover: { readonly defaultUrl: string | null; readonly localeUrls: Readonly<Record<string, string>> } | null = null;
    const gallery: {
      readonly id: string;
      readonly defaultUrl: string | null;
      readonly localeUrls: Readonly<Record<string, string>>;
      readonly caption: Readonly<Record<string, string>>;
    }[] = [];

    try {
      if (webOwner) await this.webStorefrontOwner(selectorValue, expectedHandle, webOwner);
      if (!isStillCurrent()) throw new Error('local-development-registration-not-found');
    } catch (error) {
      await discardPendingGrants();
      throw error;
    }

    await this.revokeStorefrontAssetGrants(selectorValue, nextGrants);
    if (nextGrants.size > 0) this.storefrontAssetGrants.set(selectorValue, nextGrants);
    if (webOwner && nextGrants.size > 0) {
      this.webStorefrontOwners.set(selectorValue, { handle: expectedHandle, account: webOwner.account });
      this.ensureWebHealthTimer();
    }

    return {
      selector: selectorValue,
      storefront: {
        category,
        defaultLocale,
        locales,
        cover,
        gallery,
        ...(preview ? { preview } : {}),
        ...(previewError ? { previewError } : {}),
      },
    };
  }

  private async webStorefrontOwner(selectorValue: string, handle: string, expected?: {
    account: WebDevAccountSummary;
    project: NimiElectronLocalDevelopmentRegistration['project'];
  }) {
    try {
      const [mode, account, registrations] = await Promise.all([
        this.readDeveloperModeEnabled(), this.readActiveWebAccount(), this.control.listRegistrations(),
      ]);
      if (mode !== 'enabled') throw new Error(mode === 'disabled' ? 'local-development-developer-mode-disabled' : 'local-development-launcher-unavailable');
      if (!account || (expected && (expected.account.accountId !== account.accountId
        || expected.account.accountGeneration !== account.accountGeneration
        || expected.account.realmEnvironmentId !== account.realmEnvironmentId))
        || !await this.webApprovalStore.has(account.realmEnvironmentId, account.accountId, handle)) {
        throw new Error('local-development-account-required');
      }
      const project = registrations.find((row) => row.registrationHandle === handle && row.project.shell === 'web')?.project;
      if (!project || this.webRegistrationSelectors.get(selectorValue) !== handle || this.removingRegistrationHandles.has(handle)) {
        throw new Error('local-development-registration-not-found');
      }
      if (expected && (expected.project.appId !== project.appId || expected.project.sourceGeneration !== project.sourceGeneration
        || expected.project.declarationGeneration !== project.declarationGeneration || expected.project.canonicalProjectRoot !== project.canonicalProjectRoot)) {
        throw new Error('local-development-project-changed');
      }
      const manifest = path.join(project.canonicalProjectRoot, 'nimi.app.yaml');
      if (project.canonicalManifestPath !== manifest || await realpath(manifest) !== manifest) {
        throw new Error('local-development-project-changed');
      }
      return { account, project };
    } catch (error) {
      await this.revokeStorefrontAssetGrants(selectorValue);
      throw error;
    }
  }

  private async registeredProjectRoot(selectorValue: string): Promise<string> {
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    // Concurrent artwork/README reads share one live ownership lookup. Do not
    // retain a registration snapshot after the read or use it for App actions.
    this.presentationRegistrations ??= this.control.listRegistrations().finally(() => { this.presentationRegistrations = null; });
    const registration = (await this.presentationRegistrations)
      .find((candidate) => candidate.registrationHandle === registrationHandle);
    if (!registration || registration.project.shell !== 'electron' || this.registrationSelectors.get(selectorValue) !== registrationHandle) {
      throw new Error('local-development-registration-not-found');
    }
    return registration.project.canonicalProjectRoot;
  }

  private async removeRegistration(payload: Readonly<Record<string, unknown>>): Promise<{ readonly selector: string; readonly removed: true }> {
    if (Object.keys(payload).join('|') !== 'selector') throw new Error('local-development-registration-not-found');
    const selectorValue = selector(payload.selector, 'dev-project');
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    this.registrationRemovalSequences.set(registrationHandle, ++this.registrationIntentSequence);
    this.removingRegistrationHandles.add(registrationHandle);
    try {
      for (const run of this.runs.values()) {
        const registrationOwnerHandle = run.registrationOwnerHandle ?? run.registrationHandle;
        const cleanupPending = !run.stoppedCleanupComplete || Boolean(run.pendingEndRunRegistrationHandle);
        if (registrationOwnerHandle === registrationHandle && (!run.stopped || cleanupPending)) {
          await this.stopRun(run, 'registration-removed');
        }
      }
      await this.revokeStorefrontAssetGrants(selectorValue);
      await this.control.removeRegistration(registrationHandle);
      this.registrationSelectors.delete(selectorValue);
      this.onRegistrationsChanged?.();
      return { selector: selectorValue, removed: true };
    } finally {
      this.removingRegistrationHandles.delete(registrationHandle);
    }
  }

  private async resolveTunnelBinding(
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly selector: string; readonly launchSelector: string }> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle || !/^[0-9a-f]{64}$/u.test(registrationHandle)) {
      throw new Error('local-development-registration-not-found');
    }
    const registration = (await this.control.listRegistrations())
      .find((candidate) => candidate.registrationHandle === registrationHandle);
    if (!registration || registration.project.shell !== 'electron') {
      this.registrationSelectors.delete(selectorValue);
      throw new Error('local-development-registration-not-found');
    }
    return {
      selector: selectorValue,
      launchSelector: runtimeRegistrationHandle(registration.registrationHandle),
    };
  }

  private async startRegistration(payload: Readonly<Record<string, unknown>>): Promise<ReturnType<typeof projectRun>> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    const registration = (await this.control.listRegistrations())
      .find((candidate) => candidate.registrationHandle === registrationHandle);
    if (!registration || registration.project.shell !== 'electron') {
      throw new Error('local-development-registration-not-found');
    }
    if (this.closing) throw new Error('local-development-owner-closing');
    const active = [...this.runs.values()].find((run) => (
      !run.stopped
      && run.registrationHandle === registrationHandle
      && (run.status.retryable || !RESTARTABLE_RUN_STATES.has(run.status.state))
    ));
    if (active) {
      active.desktopManaged = true;
      this.clearLauncherLease(active);
      if (active.status.state === 'running') {
        await this.control.focusHost(active.supervisorRunId);
      }
      if (!active.stopped) {
        return projectRun(active.status, selectorValue);
      }
    }
    const status = await this.startIntent(
      registration.project.appId,
      registration.project.canonicalProjectRoot,
      registration.project.shell,
      undefined,
      'desktop',
      registrationHandle,
    );
    return projectRun(status, selectorValue);
  }

  private async stopRegistrationRun(payload: Readonly<Record<string, unknown>>): Promise<{ readonly selector: string; readonly stopped: true }> {
    const value = exact(payload, ['selector']);
    const selectorValue = selector(value.selector, 'dev-project');
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-run-not-found');
    const matchingRuns = [...this.runs.values()].filter((run) => (
      (run.registrationOwnerHandle ?? run.registrationHandle) === registrationHandle
    ));
    if (matchingRuns.length === 0) throw new Error('local-development-run-not-found');
    const stoppableRuns = matchingRuns.filter((run) => !run.stopped || !run.stoppedCleanupComplete);
    await Promise.all(stoppableRuns.map((run) => this.stopRun(run, 'stopped')));
    return { selector: selectorValue, stopped: true };
  }

  // @nimi-authority: rule.nimi.desktop.shell-ui.r065
  private async focusRegistration(payload: Readonly<Record<string, unknown>>): Promise<ReturnType<typeof projectRun>> {
    if (this.closing) throw new Error('local-development-owner-closing');
    const value = exact(payload, ['selector', 'generation', 'requestId']);
    const { generation, requestId } = parseSystemEntryFocusContext({ generation: value.generation, requestId: value.requestId });
    if (!this.authorizeSystemEntryFocus) throw new Error('system-entry-admission-required');
    const selectorValue = selector(value.selector, 'dev-project');
    return this.focusRunningRegistration(selectorValue, () =>
      this.authorizeSystemEntryFocus!(generation, requestId, { kind: 'local-development', selector: selectorValue }));
  }

  async focusRunningRegistration(selectorValue: string, authorize: () => Promise<() => void>): Promise<ReturnType<typeof projectRun>> {
    const registrationHandle = this.registrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    const registration = (await this.control.listRegistrations()).find(row => row.registrationHandle === registrationHandle);
    const assertCurrent = await authorize();
    if (this.closing || !registration || registration.project.shell !== 'electron'
      || this.registrationSelectors.get(selectorValue) !== registrationHandle) throw new Error('local-development-registration-not-found');
    const run = [...this.runs.values()].find(candidate => !candidate.stopped
      && candidate.registrationHandle === registrationHandle && candidate.status.state === 'running');
    if (!run) throw new Error('local-development-run-not-found');
    assertCurrent();
    await this.control.focusHost(run.supervisorRunId);
    if (run.stopped || run.registrationHandle !== registrationHandle || run.status.state !== 'running') throw new Error('local-development-run-not-found');
    return projectRun(run.status, selectorValue);
  }

  private startSupervisor(run: RunContext): void {
    if (run.supervising || run.stopped) return;
    run.supervising = true;
    void this.supervise(run).finally(() => {
      run.supervising = false;
    });
  }

  private touchLauncherLease(run: RunContext): void {
    if (run.stopped || run.desktopManaged) return;
    if (run.launcherLeaseTimer) clearTimeout(run.launcherLeaseTimer);
    run.launcherLeaseTimer = setTimeout(() => {
      run.launcherLeaseTimer = undefined;
      if (run.stopped) return;
      void this.stopRun(run, 'launcher-disconnected').catch(() => undefined);
    }, this.launcherLeaseMs);
  }

  private clearLauncherLease(run: RunContext): void {
    if (run.launcherLeaseTimer) clearTimeout(run.launcherLeaseTimer);
    run.launcherLeaseTimer = undefined;
  }

  private async supervise(run: RunContext): Promise<void> {
    try {
      if (run.plan.carrier !== 'managed-web') {
        setRunState(run, 'building', 'Building Electron main and preload', undefined, false);
        await this.runPackageScript(run, 'build:electron');
        if (run.stopped || !await this.developmentLaunchCurrent(run)) return;
      }
      await assertLocalDevelopmentRendererOriginAvailable(run.plan.rendererOrigin);
      if (run.stopped) return;
      run.renderer = this.spawnPackageScript(run, 'dev:renderer');
      await waitForRenderer(run.plan.rendererOrigin, run.renderer, () => run.stopped);
      if (run.plan.carrier !== 'managed-web') {
        const electronSourceRoot = run.plan.hostSourceDirectory;
        run.electronSourceFingerprint = await captureLocalDevelopmentElectronSourceFingerprint(electronSourceRoot);
      }
      await this.launchHost(run);
      if (run.stopped) return;
      if (run.plan.carrier !== 'managed-web') {
        const electronSourceRoot = run.plan.hostSourceDirectory;
        run.watcher = watch(electronSourceRoot, { recursive: true }, (eventType, filename) => {
          if (run.stopped) return;
          run.electronSourceWatchTriggers ??= new Set();
          if (run.electronSourceWatchTriggers.size < 16) {
            run.electronSourceWatchTriggers.add(formatLocalDevelopmentWatchTrigger(eventType, filename));
          }
          run.rebuildRequested = true;
          if (run.rebuildTimer) clearTimeout(run.rebuildTimer);
          run.rebuildTimer = setTimeout(() => {
            run.rebuildTimer = undefined;
            void this.rebuild(run);
          }, REBUILD_DEBOUNCE_MS);
        });
      }
      this.ensureHealthTimer(run);
      const renderer = run.renderer;
      renderer.once('exit', (code) => {
        if (run.stopped || run.tearingDown || run.renderer !== renderer) return;
        run.renderer = undefined;
        void this.handleUnexpectedRendererExit(run, code);
      });
    } catch (error) {
      if (!run.stopped) setRunState(run, 'failed', reason(error), reason(error), false);
      try {
        await this.stopRunProcesses(run);
      } catch {
        if (!run.stopped) setRunState(run, 'cleanup-failed', 'local-development-process-cleanup-failed', 'local-development-process-cleanup-failed', false);
      }
    }
  }

  private async rebuild(run: RunContext): Promise<void> {
    if (run.stopped || run.rebuilding) return;
    run.rebuilding = true;
    try {
      if (run.refreshRegistrationPromise) await run.refreshRegistrationPromise;
      if (run.stopped) return;
      if (!run.renderer) {
        this.startSupervisor(run);
        return;
      }
      do {
        run.rebuildRequested = false;
        const watchTriggers = [...(run.electronSourceWatchTriggers ?? [])];
        run.electronSourceWatchTriggers?.clear();
        const electronSourceFingerprint = await captureLocalDevelopmentElectronSourceFingerprint(
          run.plan.hostSourceDirectory,
        );
        if (electronSourceFingerprint === run.electronSourceFingerprint) {
          appendLog(run, 'supervisor', 'ignored metadata-only Electron source watch event');
          continue;
        }
        setRunState(run, 'restarting', 'Rebuilding Electron main and preload', undefined, true);
        appendLog(run, 'supervisor', `Electron source content changed; observed watch triggers: ${watchTriggers.join(', ') || 'path unavailable'}`);
        await this.runPackageScript(run, 'build:electron');
        if (run.stopped) return;
        run.electronSourceFingerprint = electronSourceFingerprint;
        await this.replaceHost(run);
      } while (run.rebuildRequested && !run.stopped);
    } catch (error) {
      if (!run.stopped) {
        setRunState(run, 'build-failed', reason(error), 'local-development-build-failed', true);
      }
    } finally {
      run.rebuilding = false;
    }
  }

  private async launchHost(run: RunContext): Promise<void> {
    if (!run.registrationHandle) throw new Error('local-development-registration-not-found');
    const launchCdpPort = run.cdpPort ?? run.requestedCdpPort;
    const sourceLocalDevelopment = (
      process.platform === 'darwin'
      && process.env.NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT === '1'
    ) || (
      process.platform === 'win32'
      && process.env.NIMI_WINDOWS_SOURCE_LOCAL_DEVELOPMENT === '1'
    );
    const hostLaunch = run.plan.carrier === 'managed-web'
      ? resolveLocalDevelopmentElectronHostLaunch({
        carrier: 'managed-web',
        carrierScript: run.plan.carrierScript,
        rendererOrigin: run.plan.rendererOrigin,
        cdpPort: launchCdpPort,
        sourceLocalDevelopment,
      })
      : resolveLocalDevelopmentElectronHostLaunch({
        carrier: 'native',
        mainEntry: await canonicalElectronMain(run.plan),
        rendererOrigin: run.plan.rendererOrigin,
        cdpPort: launchCdpPort,
        sourceLocalDevelopment,
      });
    setRunState(run, 'starting', 'Starting the supervised Electron host', undefined, false);
    // @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007h
    // HTTP, IPC and watcher restarts all reach this bounded Prepare ->
    // profile preparation -> spawn/bind step holds the shared data-root gate.
    // Activity Open waits outside this gate; only the source launch owns this
    // admission. Root handoff remains exclusive, and a run stopped while queued
    // never starts.
    const outcome = await this.operationGate.runShared(async () => {
      // The build, renderer and data-root gate can outlive an off/on cycle
      // before Runtime receives its first Prepare for this launch.
      if (!run.stopped && !await this.developmentLaunchCurrent(run)) return;
      const registrationHandle = run.registrationHandle;
      if (run.stopped || !registrationHandle) throw new Error('local-development-run-stopped');
      return this.control.launch({
        registrationHandle,
        supervisorRunId: run.supervisorRunId,
        shell: 'electron',
        hostExecutablePath: run.plan.electronExecutable,
        rendererOrigin: run.plan.rendererOrigin,
        hostArguments: hostLaunch.arguments,
        workingDirectory: run.plan.projectRoot,
      });
    });
    if (!outcome) return;
    if (launchCdpPort === 0) {
      // The native carrier cleared stale port files inside the Runtime-derived
      // profile before starting this host. Electron announces the port in
      // session data; a shell without the profile helper uses user data.
      run.cdpPort = await waitForDevToolsActivePort([
        path.join(outcome.hostProfileRoot, 'session-data'),
        path.join(outcome.hostProfileRoot, 'user-data'),
      ], () => run.stopped);
      run.status.cdpPort = run.cdpPort;
    }
    run.status.hostGeneration += 1;
    setRunState(run, 'running', 'Supervised electron host is running', undefined, false);
    appendLog(run, 'supervisor', `host generation ${run.status.hostGeneration} started (pid ${outcome.processId})`);
  }

  private async replaceHost(run: RunContext): Promise<void> {
    if (!run.registrationHandle) throw new Error('local-development-registration-not-found');
    // Runtime renews a one-shot rebind witness for each live source-local Host.
    // Revoke that replaceable run lease while the original Desktop transport
    // is still stable, then terminate the old process. The persistent project
    // registration remains active and the next launch receives a fresh PID
    // binding.
    await this.endRunWithTransportRetry(run.registrationHandle, run.supervisorRunId);
    run.onExecutorChanged?.({ key: run.status.runId, displayName: run.status.displayName, state: 'scope-unavailable', intentional: true });
    await this.control.terminateHost(run.supervisorRunId);
    if (!run.stopped) await this.launchHost(run);
  }

  private ensureHealthTimer(run: RunContext): void {
    run.healthTimer ??= setInterval(() => {
      if (run.refreshingRegistration) return;
      run.refreshingRegistration = true;
      const refresh = this.refreshRegistration(run).finally(() => {
        if (run.refreshRegistrationPromise === refresh) {
          run.refreshRegistrationPromise = undefined;
          run.refreshingRegistration = false;
        }
      });
      run.refreshRegistrationPromise = refresh;
      void refresh;
    }, HEALTH_MS);
  }

  private async refreshRegistration(run: RunContext): Promise<void> {
    if (run.stopped || run.tearingDown || run.rebuilding) return;
    if (!run.registrationHandle) {
      setRunState(
        run,
        'registration-unavailable',
        'local-development-registration-unavailable',
        'local-development-registration-unavailable',
        false,
      );
      return;
    }
    try {
      const registrations = await this.control.listRegistrations().catch(ignoreCanceledHealthRead);
      if (registrations === null) return;
      const registration = registrations.find((candidate) => (
        candidate.registrationHandle === run.registrationHandle
      ));
      if (!registration) {
        await this.failClosedRun(run, {
          state: 'registration-removed',
          message: 'local-development-registration-not-found',
          reasonCode: 'local-development-registration-not-found',
          retryable: false,
          endRun: false,
          resumeRegistrationRefresh: false,
        });
        return;
      }
      if (!sameLocalDevelopmentProject(registration, run.plan)) {
        await this.failClosedRun(run, {
          state: 'project-changed',
          message: 'local-development-project-changed',
          reasonCode: 'local-development-project-changed',
          retryable: false,
          endRun: true,
          resumeRegistrationRefresh: false,
        });
        return;
      }
      const status = await this.control.hostStatus(run.supervisorRunId).catch(ignoreCanceledHealthRead);
      if (status === null) return;
      const { running, exitCode } = status;
      if (run.recoveringRuntimeTransport) {
        run.recoveringRuntimeTransport = false;
        if (running) {
          setRunState(run, 'running', 'Supervised electron host is running', undefined, false);
        }
      }
      if (!running && run.status.hostGeneration > 0) {
        // @nimi-authority: definition.nimi.platform.app-ecosystem.app-host-restart-request
        if (exitCode === NIMI_APP_HOST_RESTART_EXIT_CODE) {
          appendLog(run, 'supervisor', 'Host requested a supervised restart');
          setRunState(run, 'restarting', 'Restarting the supervised Electron host', undefined, true);
          await this.replaceHost(run);
          return;
        }
        run.onExecutorChanged?.({ key: run.status.runId, displayName: run.status.displayName, state: 'stopped', intentional: false });
        if (!run.renderer) {
          this.startSupervisor(run);
          return;
        }
        appendLog(run, 'supervisor', `host exited (code ${exitCode === null ? 'unknown' : exitCode}); ending the development run`);
        await this.stopRun(run, 'stopped');
        return;
      }
      if (running && run.registrationHandle) {
        const observedRegistration = run.registrationHandle;
        try {
          const access = await this.control.access(observedRegistration, run.supervisorRunId);
          if (run.stopped || run.registrationHandle !== observedRegistration) return;
          run.onExecutorChanged?.({ key: run.status.runId, displayName: run.status.displayName,
            state: access.available ? 'running' : access.reasonCode === 'LOCAL_APP_SESSION_REVOKED' ? 'scope-unavailable' : 'scope-unknown',
            ...(access.available ? { executionScopeRef: access.executionScopeRef } : {}),
          });
        } catch (error) {
          const code = reason(error);
          if (code === 'local-app-developer-mode-disabled') {
            await this.stopDisabledDevelopmentRun(run);
            return;
          }
          // A failed observation (including a foreign owner/run) proves no
          // invalidation. Preserve the last valid baseline without claiming
          // that the process is authorized or stopping any business work.
          if (!run.stopped && run.registrationHandle === observedRegistration) run.onExecutorChanged?.({
            key: run.status.runId, displayName: run.status.displayName, state: 'scope-unknown',
          });
        }
      }
      if (!run.supervising && !run.renderer) this.startSupervisor(run);
    } catch (error) {
      const code = reason(error);
      if (isLocalDevelopmentRuntimeTransportFailure(code)) {
        run.recoveringRuntimeTransport = true;
        setRunState(run, 'runtime-unavailable', localDevelopmentFailureMessage(code), code, true);
        return;
      }
      await this.failClosedRun(run, {
        state: resolveLocalDevelopmentRegistrationFailureState(code),
        message: code,
        reasonCode: code,
        retryable: true,
        endRun: false,
        resumeRegistrationRefresh: true,
      });
    }
  }

  private async handleUnexpectedRendererExit(run: RunContext, code: number | null): Promise<void> {
    await this.failClosedRun(run, {
      state: 'failed',
      message: `local-development-dev-server-exited-${code ?? -1}`,
      reasonCode: 'local-development-dev-server-uncontrolled',
      retryable: false,
      endRun: true,
      resumeRegistrationRefresh: false,
    });
  }

  private failClosedRun(run: RunContext, outcome: {
    readonly state: string;
    readonly message: string;
    readonly reasonCode: string;
    readonly retryable: boolean;
    readonly endRun: boolean;
    readonly resumeRegistrationRefresh: boolean;
  }): Promise<void> {
    if (run.stopped || run.tearingDown) return Promise.resolve();
    run.tearingDown = true;
    if (!outcome.resumeRegistrationRefresh) {
      run.stopped = true;
      run.stoppedCleanupComplete = false;
      this.clearLauncherLease(run);
    }
    const tearingDown = this.failClosedRunOnce(run, outcome).finally(() => {
      run.tearingDown = false;
      if (run.teardownPromise === tearingDown) run.teardownPromise = undefined;
      if (outcome.resumeRegistrationRefresh && !run.stopped) this.ensureHealthTimer(run);
    });
    run.teardownPromise = tearingDown;
    return tearingDown;
  }

  private async failClosedRunOnce(run: RunContext, outcome: {
    readonly state: string;
    readonly message: string;
    readonly reasonCode: string;
    readonly retryable: boolean;
    readonly endRun: boolean;
    readonly resumeRegistrationRefresh: boolean;
  }): Promise<void> {
    try {
      await this.teardownRun(run, outcome.endRun);
      if (!outcome.resumeRegistrationRefresh) run.stoppedCleanupComplete = true;
      setRunState(run, outcome.state, outcome.message, outcome.reasonCode, outcome.retryable);
    } catch {
      run.stopped = true;
      run.stoppedCleanupComplete = false;
      setRunState(run, 'cleanup-failed', 'local-development-process-cleanup-failed', 'local-development-process-cleanup-failed', false);
    }
  }

  private async runPackageScript(run: RunContext, script: LocalDevelopmentPackageScript): Promise<void> {
    let child: ChildProcessWithoutNullStreams | undefined;
    let code: number | null;
    try {
      child = this.spawnPackageScript(run, script);
      run.buildChild = child;
      code = await new Promise<number | null>((resolve, reject) => {
        child!.once('error', reject);
        child!.once('exit', resolve);
      });
    } catch (error) {
      const rawCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const diagnostic = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(rawCode)
        ? rawCode : 'UNKNOWN';
      appendLog(run, 'supervisor', `${script} launcher failed (${diagnostic})`);
      throw new Error('local-development-build-spawn-failed', { cause: error });
    } finally {
      if (run.buildChild === child) run.buildChild = undefined;
    }
    if (run.stopped) return;
    if (code !== 0) throw new Error(`local-development-build-failed-${code ?? -1}`);
  }

  private spawnPackageScript(run: RunContext, script: LocalDevelopmentPackageScript): ChildProcessWithoutNullStreams {
    const child = spawnLocalDevelopmentPackageScript(script, run.plan.projectRoot);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => appendLog(run, `${script}:stdout`, chunk));
    child.stderr.on('data', (chunk: string) => appendLog(run, `${script}:stderr`, chunk));
    return child;
  }

  private stopRun(run: RunContext, state: string, releasePolicy: RunReleasePolicy = 'required'): Promise<void> {
    if (run.stopped && run.stoppedCleanupComplete && !run.pendingEndRunRegistrationHandle) {
      return Promise.resolve();
    }
    if (run.stopPromise) return run.stopPromise;
    const stopping = this.stopRunAfterCurrentTeardown(run, state, releasePolicy).finally(() => {
      if (run.stopPromise === stopping) run.stopPromise = undefined;
    });
    run.stopPromise = stopping;
    return stopping;
  }

  private async stopRunAfterCurrentTeardown(run: RunContext, state: string, releasePolicy: RunReleasePolicy): Promise<void> {
    const currentTeardown = run.teardownPromise;
    if (currentTeardown) await currentTeardown;
    if (run.stopped && run.stoppedCleanupComplete && !run.pendingEndRunRegistrationHandle) return;
    await this.stopRunOnce(run, state, releasePolicy);
  }

  private async stopRunOnce(run: RunContext, state: string, releasePolicy: RunReleasePolicy): Promise<void> {
    run.stopped = true;
    run.stoppedCleanupComplete = false;
    this.clearLauncherLease(run);
    try {
      await this.teardownRun(run, true, releasePolicy);
    } catch (error) {
      const code = reason(error) === 'local-development-run-release-failed'
        ? 'local-development-run-release-failed' : 'local-development-process-cleanup-failed';
      setRunState(run, 'cleanup-failed', code, code, false);
      throw error;
    }
    run.stoppedCleanupComplete = true;
    setRunState(run, state, 'Development run stopped', undefined, false);
  }

  private async teardownRun(run: RunContext, endRun: boolean, releasePolicy: RunReleasePolicy = 'required'): Promise<void> {
    if (endRun && run.registrationHandle) {
      run.pendingEndRunRegistrationHandle ??= run.registrationHandle;
      run.registrationHandle = undefined;
    }
    // endRun also drops the native process entry. Never release it while any
    // owned build, renderer or Host cleanup is unconfirmed: a retry must retain
    // the exact process ownership it needs to prevent an orphan.
    await this.stopRunProcesses(run);
    const pendingEndRunRegistrationHandle = run.pendingEndRunRegistrationHandle;
    if (pendingEndRunRegistrationHandle) {
      try {
        await this.endRunWithTransportRetry(pendingEndRunRegistrationHandle, run.supervisorRunId);
        if (run.pendingEndRunRegistrationHandle === pendingEndRunRegistrationHandle) {
          run.pendingEndRunRegistrationHandle = undefined;
        }
      } catch (error) {
        const code = reason(error);
        if (releasePolicy === 'quit-after-process-exit' && isLocalDevelopmentRuntimeTransportFailure(code)) {
          // Only quit may finish after confirmed local cleanup and a known
          // Runtime transport failure. Keep the pending release, do not claim
          // that Runtime acknowledged it, and disclose only the closed code.
          appendLog(run, 'supervisor', `Owned processes stopped; Runtime run release unavailable (${code})`);
          process.stderr.write(`[local-development-shutdown] stage=run-release code=${code}\n`);
          return;
        }
        throw new Error('local-development-run-release-failed', { cause: error });
      }
    }
  }

  private async endRunWithTransportRetry(registrationHandle: string, supervisorRunId: string): Promise<void> {
    try {
      await this.control.endRun(registrationHandle, supervisorRunId);
    } catch (error) {
      if (!isLocalDevelopmentRuntimeTransportFailure(reason(error))) throw error;
      await this.control.endRun(registrationHandle, supervisorRunId);
    }
  }

  private async stopRunProcesses(run: RunContext): Promise<void> {
    const failures: unknown[] = [];
    if (run.rebuildTimer) clearTimeout(run.rebuildTimer);
    if (run.healthTimer) clearInterval(run.healthTimer);
    run.rebuildTimer = undefined;
    run.healthTimer = undefined;
    run.rebuildRequested = false;
    try {
      run.watcher?.close();
      run.watcher = undefined;
    } catch (error) {
      failures.push(error);
    }
    const buildChild = run.buildChild;
    if (buildChild && buildChild.exitCode === null && buildChild.pid) {
      try {
        await terminateTree(buildChild);
        if (run.buildChild === buildChild) run.buildChild = undefined;
      } catch (error) {
        failures.push(error);
      }
    } else if (run.buildChild === buildChild) {
      run.buildChild = undefined;
    }
    const renderer = run.renderer;
    if (renderer && renderer.exitCode === null && renderer.pid) {
      try {
        await terminateTree(renderer);
        if (run.renderer === renderer) run.renderer = undefined;
      } catch (error) {
        failures.push(error);
      }
    } else if (run.renderer === renderer) {
      run.renderer = undefined;
    }
    try {
      await this.control.terminateHost(run.supervisorRunId);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) throw new AggregateError(failures, 'local-development-process-cleanup-failed');
  }

  private async startWebRun(appId: string, projectRoot: string, origin: string): Promise<{
    readonly runId: string;
    readonly registrationHandle: string;
    readonly sourceRevision: number;
    readonly account: PublicWebDevAccount;
    readonly app: PublicWebDevAppSummary;
  }> {
    if (this.closing) throw new LocalDevelopmentWebError('local-development-owner-closing');
    await this.requireWebDeveloperMode();
    const account = await this.readActiveWebAccount();
    if (!account) throw new LocalDevelopmentWebError('local-development-account-required');
    await this.checkLaunchProject(appId, projectRoot, 'web');

    const supervisorRunId = randomIdentifier();
    const runId = randomSelector('dev-run');
    let registration: NimiElectronLocalDevelopmentRegistration;
    try {
      registration = await this.control.register({
        expectedAppId: appId,
        projectRoot,
        shell: 'web',
        supervisorRunId,
      });
    } catch (error) {
      const code = reason(error);
      if (code === 'local-app-developer-mode-disabled') {
        await this.stopAllWebRuns();
        throw new LocalDevelopmentWebError('local-development-developer-mode-disabled', error);
      }
      throw error;
    }
    if (registration.project.shell !== 'web') {
      await this.endWebRunBestEffort(registration.registrationHandle, supervisorRunId);
      throw new LocalDevelopmentWebError('local-development-project-changed');
    }
    let capabilityContractRefs: readonly string[];
    try {
      capabilityContractRefs = await readElectronCapabilityContractRefs(
        registration.project.canonicalManifestPath,
      );
    } catch (error) {
      await this.endWebRunBestEffort(registration.registrationHandle, supervisorRunId);
      if (error instanceof ElectronLocalDevelopmentPlanError) throw error;
      throw new LocalDevelopmentWebError('local-development-project-changed', error);
    }

    try {
      await this.ensureWebApproval({
        account,
        registrationHandle: registration.registrationHandle,
        appId: registration.project.appId,
        displayName: registration.project.displayName,
        canonicalProjectRoot: registration.project.canonicalProjectRoot,
        origin,
        appAccess: registration.project.appAccess,
        capabilityContractRefs,
      });
      return await this.operationGate.runShared(async () => {
        if (this.closing) throw new LocalDevelopmentWebError('local-development-owner-closing');
        await this.requireWebDeveloperMode();
        await this.requireWebAccount(account.accountId, account.accountGeneration);
        const current = (await this.control.listRegistrations()).find(row => row.registrationHandle === registration.registrationHandle);
        if (!current || current.project.sourceGeneration !== registration.project.sourceGeneration
          || current.project.declarationGeneration !== registration.project.declarationGeneration) {
          throw new LocalDevelopmentWebError('local-development-project-changed');
        }
        const previousRuns = [...this.webDevRuns.values()].filter((candidate) => (
          !candidate.stopped && candidate.registrationHandle === registration.registrationHandle
        ));
        for (const previous of previousRuns) {
          await this.stopWebRun(previous);
        }

        const sourceRevision = registration.project.declarationGeneration || 1;
        const webRun: WebDevRunContext = {
          runId,
          supervisorRunId,
          registrationHandle: registration.registrationHandle,
          origin,
          appId: registration.project.appId,
          displayName: registration.project.displayName,
          canonicalProjectRoot: registration.project.canonicalProjectRoot,
          appAccess: [...registration.project.appAccess],
          capabilityContractRefs: [...capabilityContractRefs],
          sourceRevision,
          accountGeneration: account.accountGeneration,
          startedAtUnixMs: Date.now(),
          stopping: false,
          stopped: false,
        };
        this.webDevRuns.set(runId, webRun);
        this.ensureWebRegistrationSelector(registration.registrationHandle);
        this.touchWebLauncherLease(webRun);
        this.ensureWebHealthTimer();

        return {
          runId,
          registrationHandle: registration.registrationHandle,
          sourceRevision,
          account: projectPublicWebDevAccount(account)!,
          app: {
            appId: webRun.appId,
            displayName: webRun.displayName,
            appAccess: [...webRun.appAccess],
            capabilityContractRefs: [...webRun.capabilityContractRefs],
          },
        };
      });
    } catch (error) {
      await this.endWebRunBestEffort(registration.registrationHandle, supervisorRunId);
      throw error;
    }
  }

  private async statusWebRun(runId: string): Promise<{
    readonly active: boolean;
    readonly developerMode: boolean;
    readonly account: PublicWebDevAccount | null;
    readonly app?: PublicWebDevAppSummary;
    readonly sourceRevision?: number;
    readonly reasonCode: string | null;
  }> {
    const [developerMode, account] = await Promise.all([
      this.readDeveloperModeEnabled(),
      this.readActiveWebAccount(),
    ]);
    const publicAccount = projectPublicWebDevAccount(account);
    if (developerMode === 'disabled') {
      this.rejectAllPendingWebApprovals();
      await this.stopAllWebRuns();
      return {
        active: false,
        developerMode: false,
        account: publicAccount,
        reasonCode: 'local-development-developer-mode-disabled',
      };
    }
    const webRun = this.webDevRuns.get(runId);
    if (!webRun || webRun.stopped) {
      return {
        active: false,
        developerMode: true,
        account: publicAccount,
        reasonCode: 'local-development-run-stopped',
      };
    }
    if (webRun.stopping) throw new LocalDevelopmentWebError('local-development-run-stopping');
    this.touchWebLauncherLease(webRun);
    if (developerMode === 'unavailable') throw new LocalDevelopmentWebError('local-development-launcher-unavailable');
    return {
      active: true,
      developerMode: true,
      account: publicAccount,
      app: {
        appId: webRun.appId,
        displayName: webRun.displayName,
        appAccess: [...webRun.appAccess],
        capabilityContractRefs: [...webRun.capabilityContractRefs],
      },
      sourceRevision: webRun.sourceRevision,
      reasonCode: account ? null : 'local-development-account-required',
    };
  }

  private async connectWebPeer(runId: string, origin: string, offerSdp: string, expectedAccountId: string, expectedAccountGeneration: string): Promise<{
    readonly connectionId: string;
    readonly answerSdp: string;
    readonly expiresAt: string;
  }> {
    return this.operationGate.runShared(async () => {
      if (this.closing) throw new LocalDevelopmentWebError('local-development-owner-closing');
      const webRun = this.webDevRuns.get(runId);
      if (!webRun || webRun.stopping) throw new LocalDevelopmentWebError('local-development-run-not-found');
      if (origin !== webRun.origin) throw new LocalDevelopmentWebError('local-development-origin-invalid');
      await this.requireWebDeveloperMode();
      const account = await this.requireWebAccount(expectedAccountId, expectedAccountGeneration);
      if (!(await this.webApprovalStore.has(account.realmEnvironmentId, account.accountId, webRun.registrationHandle))) {
        throw new LocalDevelopmentWebError('local-development-approval-required', undefined,
          'Press Ctrl+C to stop, rerun the same command, and confirm this project in Nimi Home for the current account.');
      }
      if (webRun.stopping) throw new LocalDevelopmentWebError('local-development-run-not-found');
      this.touchWebLauncherLease(webRun);
      const peerRun = { registrationHandle: webRun.registrationHandle, supervisorRunId: webRun.supervisorRunId };
      let connected;
      try {
        connected = await this.control.connectLocalDevelopmentWebPeer({ ...peerRun, origin, offerSdp });
      } catch (error) {
        if (reason(error) === 'local-app-developer-mode-disabled') {
          this.rejectAllPendingWebApprovals();
          await this.stopAllWebRuns();
          throw new LocalDevelopmentWebError('local-development-developer-mode-disabled', error);
        }
        throw error;
      }
      try {
        await this.requireWebAccount(expectedAccountId, expectedAccountGeneration);
        if (webRun.stopping) throw new LocalDevelopmentWebError('local-development-run-not-found');
      } catch (error) {
        await this.control.disconnectLocalDevelopmentWebPeers({ ...peerRun, connectionIds: [connected.connectionId] })
          .catch((failure: unknown) => process.stderr.write(`[local-development] peer disconnect failed: ${reason(failure)}\n`));
        throw error;
      }
      return {
        connectionId: connected.connectionId,
        answerSdp: connected.answerSdp,
        expiresAt: new Date(connected.expiresAtUnixMs).toISOString(),
      };
    });
  }

  private async disconnectWebPeers(runId: string, connectionIds: readonly string[]): Promise<{
    readonly closedPeers: number;
  }> {
    const webRun = this.webDevRuns.get(runId);
    if (!webRun || webRun.stopped || connectionIds.length === 0) {
      return { closedPeers: 0 };
    }
    const result = await this.control.disconnectLocalDevelopmentWebPeers({
      registrationHandle: webRun.registrationHandle,
      supervisorRunId: webRun.supervisorRunId,
      connectionIds,
    });
    return { closedPeers: result.closedPeers };
  }

  private async stopWebRunById(runId: string): Promise<void> {
    const webRun = this.webDevRuns.get(runId);
    if (!webRun) return;
    await this.stopWebRun(webRun);
  }

  private async listWebRegistrations(): Promise<PublicWebDevelopmentRegistration[]> {
    const rows = (await this.control.listRegistrations())
      .filter((registration) => registration.project.shell === 'web');
    const currentHandles = new Set(rows.map((registration) => registration.registrationHandle));
    for (const [selectorValue, handle] of this.webRegistrationSelectors) {
      if (!currentHandles.has(handle)) {
        this.webRegistrationSelectors.delete(selectorValue);
        await this.revokeStorefrontAssetGrants(selectorValue);
      }
    }
    return Promise.all(rows.map(async (registration): Promise<PublicWebDevelopmentRegistration> => {
      const refs = await readElectronCapabilityContractRefs(registration.project.canonicalManifestPath).catch(() => null);
      const selectorValue = this.ensureWebRegistrationSelector(registration.registrationHandle);
      return {
        selector: selectorValue,
        appId: registration.project.appId,
        displayName: registration.project.displayName,
        canonicalProjectRoot: registration.project.canonicalProjectRoot,
        shell: 'web',
        appAccess: [...registration.project.appAccess],
        ...(refs === null ? { sourceUnavailable: true as const } : {}),
        capabilityContractRefs: refs ?? [],
        sourceGeneration: registration.project.sourceGeneration,
        declarationGeneration: registration.project.declarationGeneration,
        registeredAtUnixMs: registration.registeredAtUnixMs,
        updatedAtUnixMs: registration.updatedAtUnixMs,
      };
    }));
  }

  private async listWebRuns(): Promise<PublicWebDevelopmentRun[]> {
    await this.listWebRegistrations().catch(() => undefined);
    const active: PublicWebDevelopmentRun[] = [];
    for (const webRun of this.webDevRuns.values()) {
      if (webRun.stopped) continue;
      const selectorValue = this.ensureWebRegistrationSelector(webRun.registrationHandle);
      active.push({
        runId: webRun.runId,
        selector: selectorValue,
        appId: webRun.appId,
        displayName: webRun.displayName,
        canonicalProjectRoot: webRun.canonicalProjectRoot,
        origin: webRun.origin,
        shell: 'web',
        state: 'running',
        startedAtUnixMs: webRun.startedAtUnixMs,
      });
    }
    return active;
  }

  private async stopWebRunCommand(payload: Readonly<Record<string, unknown>>): Promise<{
    readonly runId: string;
    readonly stopped: true;
  }> {
    const value = exact(payload, ['runId']);
    const runId = selector(value.runId, 'dev-run');
    const webRun = this.webDevRuns.get(runId);
    if (!webRun) throw new Error('local-development-run-not-found');
    await this.stopWebRun(webRun);
    return { runId, stopped: true };
  }

  private async removeWebRegistration(payload: Readonly<Record<string, unknown>>): Promise<{
    readonly selector: string;
    readonly removed: true;
  }> {
    if (Object.keys(payload).join('|') !== 'selector') throw new Error('local-development-registration-not-found');
    const selectorValue = selector(payload.selector, 'dev-project');
    const registrationHandle = this.webRegistrationSelectors.get(selectorValue);
    if (!registrationHandle) throw new Error('local-development-registration-not-found');
    this.registrationRemovalSequences.set(registrationHandle, ++this.registrationIntentSequence);
    this.removingRegistrationHandles.add(registrationHandle);
    try {
      for (const pending of [...this.pendingWebApprovals.values()]) {
        if (pending.registrationHandle === registrationHandle) pending.settle(false);
      }
      const matchingRuns = [...this.webDevRuns.values()].filter((run) => (
        run.registrationHandle === registrationHandle && !run.stopped
      ));
      await Promise.all(matchingRuns.map((run) => this.stopWebRun(run)));
      await this.revokeStorefrontAssetGrants(selectorValue);
      await this.webApprovalStore.revokeRegistration(registrationHandle);
      await this.control.removeRegistration(registrationHandle);
      this.webRegistrationSelectors.delete(selectorValue);
      return { selector: selectorValue, removed: true };
    } finally {
      this.removingRegistrationHandles.delete(registrationHandle);
    }
  }

  private listPendingWebApprovals(): PublicWebDevelopmentApproval[] {
    return [...this.pendingWebApprovals.values()].map((entry) => entry.projection);
  }

  private resolvePendingWebApproval(payload: Readonly<Record<string, unknown>>): {
    readonly requestId: string;
    readonly approved: boolean;
  } {
    const value = exact(payload, ['approved', 'requestId']);
    if (typeof value.approved !== 'boolean') throw new Error('local-development-intent-invalid');
    const requestId = selector(value.requestId, 'dev-web-approval');
    const pending = this.pendingWebApprovals.get(requestId);
    if (!pending) throw new Error('local-development-approval-not-found');
    pending.settle(value.approved);
    return { requestId, approved: value.approved };
  }

  private async ensureWebApproval(input: {
    readonly account: WebDevAccountSummary;
    readonly registrationHandle: string;
    readonly appId: string;
    readonly displayName: string;
    readonly canonicalProjectRoot: string;
    readonly origin: string;
    readonly appAccess: readonly string[];
    readonly capabilityContractRefs: readonly string[];
  }): Promise<void> {
    if (await this.webApprovalStore.has(
      input.account.realmEnvironmentId,
      input.account.accountId,
      input.registrationHandle,
    )) {
      return;
    }
    const requestId = randomSelector('dev-web-approval');
    const projection: PublicWebDevelopmentApproval = {
      requestId,
      appId: input.appId,
      displayName: input.displayName,
      canonicalProjectRoot: input.canonicalProjectRoot,
      origin: input.origin,
      appAccess: [...input.appAccess],
      capabilityContractRefs: [...input.capabilityContractRefs],
      accountDisplayName: input.account.displayName,
      createdAtUnixMs: Date.now(),
    };
    const approved = await this.requestWebApproval({
      projection,
      realmEnvironmentId: input.account.realmEnvironmentId,
      accountId: input.account.accountId,
      accountGeneration: input.account.accountGeneration,
      registrationHandle: input.registrationHandle,
    });
    if (this.closing) throw new LocalDevelopmentWebError('local-development-owner-closing');
    await this.requireWebDeveloperMode();
    const currentAccount = await this.readActiveWebAccount();
    if (!currentAccount
      || currentAccount.realmEnvironmentId !== input.account.realmEnvironmentId
      || currentAccount.accountId !== input.account.accountId
      || currentAccount.accountGeneration !== input.account.accountGeneration) {
      throw new LocalDevelopmentWebError('local-development-account-required');
    }
    if (!approved) throw new LocalDevelopmentWebError('local-development-consent-denied');
    await this.webApprovalStore.approve(
      input.account.realmEnvironmentId,
      input.account.accountId,
      input.registrationHandle,
    );
  }

  private requestWebApproval(input: {
    readonly projection: PublicWebDevelopmentApproval;
    readonly realmEnvironmentId: string;
    readonly accountId: string;
    readonly accountGeneration: string;
    readonly registrationHandle: string;
  }): Promise<boolean> {
    if (this.webHostDeps.confirmWebDevelopment) {
      return Promise.resolve(this.webHostDeps.confirmWebDevelopment(input.projection)).catch(() => false);
    }
    const timeoutMs = this.webHostDeps.webApprovalTimeoutMs ?? WEB_APPROVAL_TIMEOUT_MS;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => settle(false), timeoutMs);
      const settle = (approved: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.pendingWebApprovals.delete(input.projection.requestId)) {
          this.notifyPendingWebApprovalsChanged();
        }
        resolve(approved);
      };
      this.pendingWebApprovals.set(input.projection.requestId, {
        projection: input.projection,
        realmEnvironmentId: input.realmEnvironmentId,
        accountId: input.accountId,
        accountGeneration: input.accountGeneration,
        registrationHandle: input.registrationHandle,
        settle,
      });
      this.notifyPendingWebApprovalsChanged();
      void this.webHostDeps.focusHomeWindow?.().catch(() => undefined);
    });
  }

  private notifyPendingWebApprovalsChanged(): void {
    try {
      this.webHostDeps.onPendingWebApprovalsChanged?.();
    } catch {
      // Event notification failures must not prevent approval state transitions.
    }
  }

  private rejectAllPendingWebApprovals(): void {
    for (const pending of [...this.pendingWebApprovals.values()]) {
      pending.settle(false);
    }
  }

  private ensureWebRegistrationSelector(registrationHandle: string): string {
    let selectorValue = [...this.webRegistrationSelectors]
      .find(([, handle]) => handle === registrationHandle)?.[0];
    selectorValue ??= randomSelector('dev-project');
    this.webRegistrationSelectors.set(selectorValue, registrationHandle);
    return selectorValue;
  }

  private touchWebLauncherLease(webRun: WebDevRunContext): void {
    if (webRun.stopping) return;
    if (webRun.launcherLeaseTimer) clearTimeout(webRun.launcherLeaseTimer);
    const leaseMs = this.webHostDeps.webLauncherLeaseMs ?? WEB_LAUNCHER_LEASE_MS;
    webRun.launcherLeaseTimer = setTimeout(() => {
      webRun.launcherLeaseTimer = undefined;
      if (webRun.stopping) return;
      void this.stopWebRun(webRun).catch(() => undefined);
    }, leaseMs);
  }

  private clearWebLauncherLease(webRun: WebDevRunContext): void {
    if (webRun.launcherLeaseTimer) clearTimeout(webRun.launcherLeaseTimer);
    webRun.launcherLeaseTimer = undefined;
  }

  private desiredWebHealthIntervalMs(): number | undefined {
    if (this.closing || (this.webDevRuns.size === 0 && this.webStorefrontOwners.size === 0)) return undefined;
    for (const run of this.webDevRuns.values()) {
      if (!run.stopped && run.stopping) return HEALTH_MS;
    }
    return WEB_HEALTH_MS;
  }

  private ensureWebHealthTimer(): void {
    const desired = this.desiredWebHealthIntervalMs();
    if (desired === undefined) {
      if (this.webHealthTimer) clearTimeout(this.webHealthTimer);
      this.webHealthTimer = undefined;
      this.webHealthTimerIntervalMs = undefined;
      return;
    }
    if (this.webHealthRefreshing) return;
    if (this.webHealthTimer && this.webHealthTimerIntervalMs === desired) return;
    if (this.webHealthTimer) clearTimeout(this.webHealthTimer);
    this.webHealthTimerIntervalMs = desired;
    this.webHealthTimer = setTimeout(() => {
      this.webHealthTimer = undefined;
      this.webHealthTimerIntervalMs = undefined;
      if (this.webHealthRefreshing || this.closing) return;
      this.webHealthRefreshing = true;
      void this.refreshWebRunsHealth().finally(() => {
        this.webHealthRefreshing = false;
        this.ensureWebHealthTimer();
      });
    }, desired);
  }

  private clearWebHealthTimerIfIdle(): void {
    this.ensureWebHealthTimer();
  }

  private async refreshWebRunsHealth(): Promise<void> {
    if (this.webDevRuns.size === 0 && this.webStorefrontOwners.size === 0) return;
    const mode = await this.readDeveloperModeEnabled();
    if (mode !== 'enabled') {
      await Promise.all([...this.webStorefrontOwners.keys()].map((key) => this.revokeStorefrontAssetGrants(key)));
    }
    if (mode === 'unavailable') return;
    if (mode === 'disabled') {
      this.rejectAllPendingWebApprovals();
      await this.stopAllWebRuns();
      return;
    }
    let activeHandles: Set<string>;
    try {
      activeHandles = new Set(
        (await this.control.listRegistrations())
          .filter((registration) => registration.project.shell === 'web')
          .map((registration) => registration.registrationHandle),
      );
    } catch (error) {
      if (reason(error) === 'local-app-developer-mode-disabled') {
        this.rejectAllPendingWebApprovals();
        await this.stopAllWebRuns();
      }
      return;
    }
    const runsToStop = [...this.webDevRuns.values()].filter((run) => (
      !run.stopped && (run.stopping || !activeHandles.has(run.registrationHandle))
    ));
    for (const [key, owner] of this.webStorefrontOwners) {
      if (!activeHandles.has(owner.handle)) await this.revokeStorefrontAssetGrants(key);
    }
    await Promise.allSettled(runsToStop.map((run) => this.stopWebRun(run)));
  }

  private stopWebRun(webRun: WebDevRunContext): Promise<void> {
    if (webRun.stopPromise) return webRun.stopPromise;
    if (webRun.stopped) return Promise.resolve();
    webRun.stopping = true;
    this.clearWebLauncherLease(webRun);
    const stopping = (async () => {
      try {
        await this.endRunWithTransportRetry(webRun.registrationHandle, webRun.supervisorRunId);
      } catch (error) {
        const code = reason(error);
        if (code !== 'local-app-developer-mode-disabled' && code !== 'local-development-registration-not-found') throw error;
      }
      webRun.stopped = true;
      this.webDevRuns.delete(webRun.runId);
      this.clearWebHealthTimerIfIdle();
    })().finally(() => {
      if (webRun.stopPromise === stopping) webRun.stopPromise = undefined;
      if (!webRun.stopped) this.ensureWebHealthTimer();
    });
    webRun.stopPromise = stopping;
    return stopping;
  }

  private async stopAllWebRuns(): Promise<void> {
    const runs = [...this.webDevRuns.values()];
    if (runs.length === 0) return;
    await Promise.allSettled(runs.map((run) => this.stopWebRun(run)));
  }

  private async endWebRunBestEffort(registrationHandle: string, supervisorRunId: string): Promise<void> {
    await this.endRunWithTransportRetry(registrationHandle, supervisorRunId).catch(() => undefined);
  }

  private async developmentLaunchRevision(): Promise<number | null> {
    const mode = await this.webHostDeps.readDeveloperModeStatus?.();
    if (!mode || mode.state === 'unavailable') throw new Error('runtime-service-unavailable');
    return mode.state === 'enabled' ? mode.revision : null;
  }

  private async developmentLaunchCurrent(run: RunContext): Promise<boolean> {
    const revision = await this.developmentLaunchRevision();
    if (run.stopped) return false;
    if (revision === run.developerModeRevision) return true;
    await this.stopDisabledDevelopmentRun(run);
    return false;
  }

  private stopDisabledDevelopmentRun(run: RunContext): Promise<void> {
    const code = 'local-app-developer-mode-disabled';
    return this.failClosedRun(run, {
      state: 'registration-unavailable', reasonCode: code, message: code,
      retryable: false, endRun: true, resumeRegistrationRefresh: false,
    });
  }

  private async readDeveloperModeEnabled(): Promise<'enabled' | 'disabled' | 'unavailable'> {
    try {
      const status = await this.webHostDeps.readDeveloperModeStatus?.();
      return status?.state ?? 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  private async requireWebDeveloperMode(): Promise<void> {
    const mode = await this.readDeveloperModeEnabled();
    if (mode === 'unavailable') throw new LocalDevelopmentWebError('local-development-launcher-unavailable');
    if (mode === 'disabled') {
      this.rejectAllPendingWebApprovals();
      await this.stopAllWebRuns();
      throw new LocalDevelopmentWebError('local-development-developer-mode-disabled');
    }
  }

  private async requireWebAccount(id: string, generation: string): Promise<WebDevAccountSummary> {
    const account = await this.readActiveWebAccount();
    if (!account || account.accountId !== id || account.accountGeneration !== generation) {
      throw new LocalDevelopmentWebError('local-development-account-required');
    }
    return account;
  }

  private async readActiveWebAccount(): Promise<WebDevAccountSummary | null> {
    if (!this.webHostDeps.readAccountSessionStatus) return null;
    try {
      return extractActiveWebDevAccount(await this.webHostDeps.readAccountSessionStatus());
    } catch (error) {
      throw new LocalDevelopmentWebError('local-development-launcher-unavailable', error);
    }
  }

}

/** @internal Focused contract-test seam. */
export async function waitForDevToolsActivePort(
  profileDirectories: string | readonly string[],
  stopped: () => boolean,
): Promise<number> {
  const sourcePaths = (typeof profileDirectories === 'string' ? [profileDirectories] : profileDirectories)
    .map((directory) => path.join(directory, DEVTOOLS_ACTIVE_PORT_FILE));
  const deadline = Date.now() + DEVTOOLS_ACTIVE_PORT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (stopped()) throw new Error('local-development-cdp-discovery-stopped');
    for (const sourcePath of sourcePaths) {
      try {
        const [rawPort = ''] = (await readFile(sourcePath, 'utf8')).split(/\r?\n/u);
        if (/^[1-9][0-9]*$/u.test(rawPort)) {
          const port = Number(rawPort);
          if (Number.isSafeInteger(port) && port >= 1024 && port <= 65535) return port;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('local-development-cdp-port-unavailable');
}

async function closeHttpServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('local-development-supervisor-http-shutdown-timeout'));
    }, 5_000);
    server.close((error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    });
    server.closeIdleConnections();
  });
}

function projectRun(status: RunStatus, selectorValue: string) {
  return {
    selector: selectorValue,
    appId: status.appId,
    displayName: status.displayName,
    canonicalProjectRoot: status.canonicalProjectRoot,
    shell: status.shell,
    state: status.state,
    message: status.message,
    ...(status.reasonCode ? { reasonCode: status.reasonCode } : {}),
    retryable: status.retryable,
    hostGeneration: status.hostGeneration,
  };
}

function runtimeRegistrationHandle(hexHandle: string): string {
  return `rar_v1_${Buffer.from(hexHandle, 'hex').toString('base64url')}`;
}

export function projectRegistration(
  selectorValue: string,
  registration: NimiElectronLocalDevelopmentRegistration,
  capabilityContractRefs: readonly string[] | null,
): RendererRegistration {
  if (registration.project.shell !== 'electron') {
    throw new Error('local-development-registration-shell-unsupported');
  }
  return {
    selector: selectorValue,
    ...(registration.project.appAccess.includes('agent.body.pc') && {
      receiverSelectorDigest: createHash('sha256').update(runtimeRegistrationHandle(registration.registrationHandle)).digest('hex'),
    }),
    appId: registration.project.appId,
    displayName: registration.project.displayName,
    canonicalProjectRoot: registration.project.canonicalProjectRoot,
    shell: registration.project.shell,
    appAccess: [...registration.project.appAccess],
    ...(capabilityContractRefs === null ? { sourceUnavailable: true as const } : {}),
    capabilityContractRefs: capabilityContractRefs ?? [],
    sourceGeneration: registration.project.sourceGeneration,
    declarationGeneration: registration.project.declarationGeneration,
    registeredAtUnixMs: registration.registeredAtUnixMs,
    updatedAtUnixMs: registration.updatedAtUnixMs,
  };
}

function sameLocalDevelopmentPlan(
  left: ElectronLocalDevelopmentPlan,
  right: ElectronLocalDevelopmentPlan,
): boolean {
  return left.appId === right.appId
    && left.displayName === right.displayName
    && left.carrier === right.carrier
    && comparableCanonicalProjectPath(left.projectRoot) === comparableCanonicalProjectPath(right.projectRoot)
    && left.rendererOrigin === right.rendererOrigin
    && comparableCanonicalProjectPath(left.electronExecutable) === comparableCanonicalProjectPath(right.electronExecutable)
    && (left.carrier === 'managed-web'
      ? (left.carrierScript ?? '') === (right.carrierScript ?? '')
      : comparableCanonicalProjectPath(left.mainEntry) === comparableCanonicalProjectPath(right.mainEntry));
}

export function sameLocalDevelopmentProject(
  registration: NimiElectronLocalDevelopmentRegistration,
  plan: ElectronLocalDevelopmentPlan,
): boolean {
  return registration.project.appId === plan.appId
    && comparableCanonicalProjectPath(registration.project.canonicalProjectRoot)
      === comparableCanonicalProjectPath(plan.projectRoot)
    && registration.project.shell === 'electron';
}

function comparableCanonicalProjectPath(value: string): string {
  const extendedUncPrefix = '\\\\?\\UNC\\';
  const extendedPrefix = '\\\\?\\';
  let normalized = value;
  if (normalized.startsWith(extendedUncPrefix)) {
    normalized = `\\\\${normalized.slice(extendedUncPrefix.length)}`;
  } else if (normalized.startsWith(extendedPrefix)) {
    normalized = normalized.slice(extendedPrefix.length);
  }
  const resolved = path.resolve(normalized);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// A failed or unregistered run keeps its registration for a retry; once its
// supervision and teardown finished it owns no build, renderer or Host process.
function isIdleRetainedRun(run: RunContext): boolean {
  return RESTARTABLE_RUN_STATES.has(run.status.state)
    && !run.supervising && !run.tearingDown && !run.rebuilding
    && !run.buildChild && !run.renderer;
}

function setRunState(run: RunContext, state: string, message: string, reasonCode: string | undefined, retryable: boolean): void {
  const changed = run.status.state !== state;
  const technical = state === 'running' ? 'running'
    : state === 'runtime-unavailable' ? 'connection-unavailable'
    : state === 'cleanup-failed' ? 'scope-unknown'
    : ['project-changed', 'registration-unavailable', 'registration-removed'].includes(state) ? 'stopped'
    : ['stopped', 'failed', 'launcher-disconnected'].includes(state) ? 'stopped' : null;
  if (technical) run.onExecutorChanged?.({ key: run.status.runId, displayName: run.status.displayName, state: technical, intentional: state === 'stopped' && run.stopped });
  run.status.state = state;
  run.status.message = message;
  run.status.retryable = retryable;
  if (reasonCode) run.status.reasonCode = reasonCode;
  else delete run.status.reasonCode;
  // Home reads the exact registration and its supervised run together.
  // Repeated health observations of the same state do not change the inventory.
  if (changed && run.registrationOwnerHandle) run.onRunStateChanged?.();
}

function appendLog(run: RunContext, stream: string, raw: string): void {
  const message = sanitizeLog(raw);
  if (!message) return;
  run.status.logSequence += 1;
  run.status.logs.push({ sequence: run.status.logSequence, stream, message });
  if (run.status.logs.length > 80) run.status.logs.splice(0, run.status.logs.length - 80);
}

function sanitizeLog(raw: string): string {
  const trimmed = raw.trim().slice(0, 2_000);
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  return ['session_proof', 'sessionproof', 'access_token', 'refresh_token', 'authorization: bearer', 'credential']
    .some((needle) => lower.includes(needle))
    ? '[sensitive supervisor output redacted]'
    : trimmed;
}

function randomSelector(prefix: string): string {
  return `${prefix}-${randomBytes(18).toString('base64url')}`;
}

function randomIdentifier(): string {
  const value = randomBytes(32).toString('hex');
  if (/^0+$/u.test(value)) throw new Error('local-development-supervisor-required');
  return value;
}

/** @internal Focused contract-test seam. */
export function formatLocalDevelopmentWatchTrigger(eventType: string, filename: string | Buffer | null): string {
  const value = filename?.toString().replaceAll('\\', '/') || '';
  const hasControlCharacter = [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  const safePath = value && !path.posix.isAbsolute(value) && !path.win32.isAbsolute(value)
    && !value.split('/').includes('..') && !hasControlCharacter
    ? value.slice(0, 200) : 'path unavailable';
  return `${eventType === 'rename' ? 'rename' : 'change'}:${safePath}`;
}

/** @internal Focused contract-test seam. */
export async function captureLocalDevelopmentElectronSourceFingerprint(sourceRoot: string): Promise<string> {
  const hash = createHash('sha256');
  await appendLocalDevelopmentElectronSource(hash, path.resolve(sourceRoot), '');
  return hash.digest('hex');
}

async function appendLocalDevelopmentElectronSource(
  hash: ReturnType<typeof createHash>,
  sourceRoot: string,
  relativeRoot: string,
): Promise<void> {
  const directory = path.join(sourceRoot, relativeRoot);
  const entries = (await readdir(directory, { withFileTypes: true }))
    .sort((left, right) => left.name.localeCompare(right.name, 'en'));
  for (const entry of entries) {
    const relativePath = path.join(relativeRoot, entry.name);
    const portablePath = relativePath.split(path.sep).join('/');
    if (entry.isDirectory()) {
      await appendLocalDevelopmentElectronSource(hash, sourceRoot, relativePath);
      continue;
    }
    hash.update(entry.isFile() ? 'file\0' : 'other\0');
    hash.update(portablePath);
    hash.update('\0');
    if (entry.isFile()) hash.update(await readFile(path.join(sourceRoot, relativePath)));
    hash.update('\0');
  }
}

// A canceled health read proves neither registration removal nor process exit.
function ignoreCanceledHealthRead(error: unknown): null {
  if (reason(error) === 'runtime-request-canceled') return null;
  throw error;
}

function reason(error: unknown): string {
  if (error instanceof ElectronLocalDevelopmentPlanError) return error.reasonCode;
  if (error && typeof error === 'object' && 'reasonCode' in error && typeof error.reasonCode === 'string') return error.reasonCode;
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/u.test(error.message)) return error.message;
  return 'local-development-supervisor-required';
}
export function resolveLocalDevelopmentRegistrationFailureState(
  reasonCode: string,
): 'runtime-unavailable' | 'registration-unavailable' {
  return isLocalDevelopmentRuntimeTransportFailure(reasonCode)
    ? 'runtime-unavailable'
    : 'registration-unavailable';
}

export function isLocalDevelopmentRuntimeTransportFailure(reasonCode: string): boolean {
  return [
    'process-replaced',
    'runtime-restarted',
    'runtime-service-error-unclassified',
    'runtime-service-repair-required',
    'runtime-service-unavailable',
    'runtime-service-untrusted',
  ].includes(reasonCode);
}

export function localDevelopmentFailureMessage(reasonCode: string): string {
  return isLocalDevelopmentRuntimeTransportFailure(reasonCode)
    ? `Source-local-development Runtime transport failed (${reasonCode}); do not request privilege elevation or install, update, start, or repair the fixed Runtime service for this development topology.`
    : reasonCode;
}
