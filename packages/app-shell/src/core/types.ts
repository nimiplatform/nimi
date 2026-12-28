import type { NimiAppFeatureAvailability, NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import type { NimiExecutionDiagnostic } from '@nimiplatform/sdk/types';
import type { RuntimeClientIdentity, RuntimeClientLoginOptions } from '@nimiplatform/sdk/realm/runtime-client';

export type NimiShellAccessMode = 'auth-required' | 'guest-preview';
export type NimiShellSurfaceTone = 'light' | 'dark' | 'auto';
export type NimiShellResolvedTone = 'light' | 'dark';
export type NimiShellLocale = 'en' | 'zh';
export type NimiShellCarrier = 'hosted-web' | 'managed-web' | 'native' | 'mobile' | 'unknown';
export const NIMI_CONNECTION_REQUIRED_REASON_CODE = 'NIMI_CONNECTION_REQUIRED' as const;
export type NimiConnectionRequiredReasonCode = typeof NIMI_CONNECTION_REQUIRED_REASON_CODE;

export type NimiRequireRuntimeAction = 'ai' | 'storage' | 'models' | 'partners';

export interface NimiCenterPrompt {
  readonly feature?: string;
  readonly action?: NimiRequireRuntimeAction;
  readonly slotId?: string;
}

export type NimiCenterTarget =
  | { readonly section?: 'overview' | 'account'; readonly prompt?: NimiCenterPrompt }
  | { readonly section: 'models'; readonly slotId?: string; readonly prompt?: NimiCenterPrompt }
  | { readonly section: 'agents'; readonly agentHandle?: NimiLocalAppAgentHandle; readonly prompt?: NimiCenterPrompt };

export type NimiRequireRuntimeReason =
  | 'signed-out'
  | 'disconnected'
  | 'connecting'
  | 'revoked'
  | 'unavailable'
  | 'shell-unavailable'
  | 'slot-unconfigured'
  | 'slot-blocked';

export interface NimiShellRequireRuntimeOptions {
  readonly feature?: string;
  readonly action?: NimiRequireRuntimeAction;
  readonly slotId?: string;
  readonly silent?: boolean;
}

export interface NimiRequireRuntimeOptions extends NimiShellRequireRuntimeOptions {
  readonly root?: ParentNode;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export type NimiRequireRuntimeReadyResult<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  ok: true;
  scope: NimiAppScope<TClient>;
}>;

export type NimiRequireRuntimeBlockedResult = Readonly<{
  ok: false;
  reason: NimiRequireRuntimeReason;
  reasonCode: NimiConnectionRequiredReasonCode;
  prompted: boolean;
  slotId?: string;
}>;

export type NimiRequireRuntimeResult<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> =
  | NimiRequireRuntimeReadyResult<TClient>
  | NimiRequireRuntimeBlockedResult;

export type NimiShellConnectStage =
  | 'gathering'
  | 'waiting-for-pc'
  | 'awaiting-pc-approval'
  | 'connecting'
  | 'connected'
  | 'closed';

export type NimiAiSlotAllowedRoute = 'local' | 'cloud' | 'external';

export interface NimiDeclaredAiSlot {
  readonly slotId: string;
  /** Optional Runtime AIConfig record slot ID when multiple capability entries share one record (e.g. 'main'). Defaults to `slotId`. */
  readonly recordSlotId?: string;
  readonly capabilityContract: string;
  readonly label?: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly localOnly?: boolean;
  readonly allowedRoutes?: readonly NimiAiSlotAllowedRoute[];
  readonly requiredFeatures?: readonly string[];
}

export interface NimiTunnelRouteRule {
  readonly path: string;
  readonly methods?: readonly string[];
  readonly kind?: 'http' | 'websocket';
  readonly websocket?: boolean;
}

export interface NimiShellRemoteAccessConfig {
  readonly mode?: 'direct' | 'pc-app-tunnel';
  readonly routes?: readonly NimiTunnelRouteRule[];
}

export interface NimiShellBootstrapHighlight {
  readonly title: string;
  readonly description?: string;
}

interface NimiShellDescription {
  readonly tagline?: string;
  readonly description?: string;
  readonly highlights?: readonly NimiShellBootstrapHighlight[];
}

export interface NimiShellBootstrap extends NimiShellDescription {
  readonly appId?: string;
  readonly slug?: string;
  readonly displayName?: string;
  /** The default copy stays at the top level. Translations only supply text. */
  readonly locales?: { readonly zh: NimiShellDescription & { readonly displayName: string } };
  readonly iconUrl?: string;
  readonly introductionUrl?: string;
  readonly clientId?: string;
  readonly sourceRevision?: number;
  readonly realmBaseUrl?: string;
  readonly officialWebBaseUrl?: string;
  readonly realmEnvironmentId?: string;
  readonly redirectUri?: string;
  readonly credentialMode?: 'same-origin-cookie';
  readonly localDev?: boolean;
  readonly accessMode?: NimiShellAccessMode;
  readonly surfaceTone?: NimiShellSurfaceTone;
  readonly aiSlots?: readonly NimiDeclaredAiSlot[];
  readonly remoteAccess?: NimiShellRemoteAccessConfig;
  readonly previewSandboxUrl?: string;
  readonly shellVersion?: string;
  readonly carrier?: NimiShellCarrier;
}

export type NimiAppIdentity = Readonly<{
  displayName: string;
  handle?: string;
  avatarUrl?: string | null;
  accountId?: string;
}>;

export type NimiAppScope<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  client: TClient;
  features: NimiAppFeatureAvailability;
  signal: AbortSignal;
  viewKey: string;
}>;

export type NimiAppView<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  viewKey: string;
  scope: NimiAppScope<TClient> | null;
}>;

export type NimiAppWebView<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = NimiAppView<TClient>;

export type NimiAppSessionIssue = Readonly<{
  area: 'identity' | 'runtime';
  message: string;
  reasonCode: string;
  actionHint?: string;
  diagnostic?: NimiExecutionDiagnostic;
}>;

export type NimiAppSessionSnapshot<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  identity:
    | { readonly status: 'checking' | 'signed-out' | 'unavailable' }
    | {
        readonly status: 'signed-in';
        readonly user: NimiAppIdentity | null;
        readonly viewKey: string;
        readonly signal: AbortSignal;
      };
  runtime:
    | {
        readonly status: 'disconnected' | 'unavailable';
        readonly displayName?: string;
        /** Explicit user intent, including calls made directly on the session. */
        readonly reason?: 'manual-disconnect' | 'signed-out';
      }
    | { readonly status: 'recovering'; readonly displayName?: string }
    | { readonly status: 'connecting'; readonly stage?: NimiShellConnectStage; readonly displayName?: string }
    | { readonly status: 'connected'; readonly scope: NimiAppScope<TClient>; readonly displayName?: string };
  busy: 'none' | 'sign-in' | 'sign-out';
  issue: NimiAppSessionIssue | null;
  pendingRevocation: boolean;
  revoked: boolean;
  view: NimiAppView<TClient> | null;
  webView: NimiAppWebView<TClient> | null;
}>;

export type NimiAppAccountBinding = {
  current(): { contextKey: string; expectedNimiAccountId?: string } | null;
  subscribe(listener: () => void): () => void;
  /** Verified SDK result for this captured website session, not a server-side
   * credential. A website backend must independently verify its association. */
  onVerifiedIdentity?(identity: Readonly<RuntimeClientIdentity>, contextKey: string): void | Promise<void>;
};

export type NimiRemoteAppConfig = Omit<RuntimeClientLoginOptions, 'currentUserContext'> & {
  accountBinding?: NimiAppAccountBinding;
  autoConnect?: boolean;
  enableTunnel?: boolean;
  remoteAccess?: NimiShellRemoteAccessConfig;
};

export type NimiAppSession<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  getSnapshot(): NimiAppSessionSnapshot<TClient>;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  acceptCallback(url: string): Promise<boolean>;
  recheck(): Promise<void>;
  connectRuntime(): Promise<void>;
  cancelSignIn(): void;
  disconnectRuntime(): void;
  /** Release this page's peer during bfcache suspension while preserving the retained view and drafts. */
  suspendRuntime(): void;
  officialWebBaseUrl?: string;
  account:
    | { readonly kind: 'app-session'; signIn(): Promise<void>; signOut(): Promise<void> }
    | { readonly kind: 'home-managed'; openAccountOwner(): Promise<void> };
  dispose(): void;
}>;

/** The selected route, independent of whether a request has run. */
export type NimiShellSlotSource = NimiAiSlotAllowedRoute | 'unset';

export interface NimiShellSlotState {
  readonly slotId: string;
  readonly capabilityContract: string;
  readonly label: string;
  readonly modelName: string;
  readonly source: NimiShellSlotSource;
  readonly verificationState?: 'verified' | 'unverified';
  readonly posture: string;
  readonly ready: boolean;
  readonly localOnly?: boolean;
  readonly voiceId?: string;
  readonly voiceName?: string;
}

export type NimiShellTunnelState =
  | 'ready'
  | 'app-not-running'
  | 'waking'
  | 'wake-failed'
  | 'unavailable';

export interface NimiShellTunnelStatus {
  readonly state: NimiShellTunnelState;
  readonly wakeEnabled?: boolean;
  readonly desktopHomeAvailable?: boolean;
  readonly pcDisplayName?: string;
  readonly reasonCode?: string;
  readonly message?: string;
}

export interface NimiShellTunnelWebSocketConnectOptions {
  readonly url: string;
  readonly protocols?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface NimiShellTunnelWebSocketChannel {
  readonly protocol: string;
  readonly extensions: string;
  readonly readyState?: 'connecting' | 'open' | 'closing' | 'closed';
  readonly bufferedAmount?: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onOpen(listener: () => void): () => void;
  onMessage(listener: (data: string | Uint8Array) => void): () => void;
  onError(listener: (error: unknown) => void): () => void;
  onClose(listener: (code: number, reason: string, wasClean: boolean) => void): () => void;
}

export interface NimiShellTunnelTransport {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  openWebSocket?(options: NimiShellTunnelWebSocketConnectOptions): Promise<NimiShellTunnelWebSocketChannel>;
  getStatus?(): Promise<NimiShellTunnelStatus>;
  requestWake?(): Promise<NimiShellTunnelStatus>;
}

export type NimiScopeChangeReason =
  | 'connected'
  | 'transient-disconnect'
  | 'manual-disconnect'
  | 'signed-out'
  | 'revoked'
  | 'session-changed';

export interface NimiShellEvents {
  /** A host with an in-place Kit partner panel may take this navigation. */
  'nimi:open-agent-center': CustomEvent<{ readonly agentHandle?: NimiLocalAppAgentHandle }>;
  'nimi:ready': CustomEvent<{ readonly shell: NimiShellElement; readonly snapshot: NimiAppSessionSnapshot }>;
  'nimi:scope-change': CustomEvent<{
    readonly scope: NimiAppScope | null;
    readonly viewKey: string | null;
    readonly retained: boolean;
    readonly reason: NimiScopeChangeReason;
  }>;
  'nimi:state-change': CustomEvent<{ readonly snapshot: NimiAppSessionSnapshot }>;
  'nimi:slot-change': CustomEvent<{ readonly slotId: string; readonly slot: NimiShellSlotState }>;
  'nimi:disconnected': CustomEvent<{ readonly manual: boolean; readonly retained: boolean }>;
  'nimi:revoked': CustomEvent<{ readonly reasonCode?: string }>;
}

export type NimiShellEventMap = NimiShellEvents;

export interface NimiShellElement extends HTMLElement {
  readonly ready: boolean;
  readonly bootstrap: NimiShellBootstrap;
  readonly locale: NimiShellLocale;
  readonly resolvedTone: NimiShellResolvedTone;
  readonly scope: NimiAppScope | null;
  readonly snapshot: NimiAppSessionSnapshot;
  readonly session: NimiAppSession | null;
  readonly tunnelStatus: NimiShellTunnelStatus | null;
  getSlotState(slotId: string): NimiShellSlotState | null;
  listSlotStates(): readonly NimiShellSlotState[];
  setDeclaredSlots(slots: readonly NimiDeclaredAiSlot[]): void;
  openCenter(target?: NimiCenterTarget): void;
  closeCenter(): void;
  requireRuntime(options?: NimiShellRequireRuntimeOptions): NimiRequireRuntimeResult;
  attachSession(session: NimiAppSession, options?: { readonly autoStart?: boolean }): void;
  attachTunnelTransport(transport: NimiShellTunnelTransport | null): void;
  getTunnelTransport(): NimiShellTunnelTransport | null;
  setTunnelStatus(status: NimiShellTunnelStatus | null): void;
  refreshSlot(slotId: string, signal?: AbortSignal): Promise<void>;
  refreshSlots(): Promise<void>;
  seedSlotsFromAccountDefault(): Promise<void>;
  selectSlotCandidate(slotId: string, candidateId: string): Promise<void>;
  selectSlotVoice(slotId: string, voiceId: string): Promise<void>;
  addEventListener<K extends keyof NimiShellEvents>(
    type: K,
    listener: (this: NimiShellElement, ev: NimiShellEvents[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof NimiShellEvents>(
    type: K,
    listener: (this: NimiShellElement, ev: NimiShellEvents[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface NimiModelPillElement extends HTMLElement {
  slotId: string;
  readonly slotState: NimiShellSlotState | null;
}
