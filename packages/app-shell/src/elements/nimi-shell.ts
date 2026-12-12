import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { NimiJsonObject, NimiJsonValue } from '@nimiplatform/sdk/contracts';
import {
  createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  type NimiAIConfigCloudConnectorOption,
  type NimiAIConfigCloudTargetOption,
  type NimiCloudModelTarget,
  type NimiAIConfigEffectiveSelection,
  type NimiAIConfigExternalTargetOption,
  type NimiAIConfigLocalLoadoutOption,
  type NimiAIConfigSnapshot,
  type NimiAppAIConfigPresetVoiceOption,
  nimiRuntimeJsonToProtoStruct,
  runtimeAIConfigStructToJson,
  modelConfigCapabilityPosture,
  modelConfigReasoningSelection,
  modelConfigCapabilityFallbackLabel,
  type NimiPortableAppAIConfigIntent,
} from '@nimiplatform/sdk/ai';
import {
  NIMI_PRELOAD_BRIDGE_KEY,
  readBootstrapFromDocument,
  type NimiShellPreloadBridgeHandle,
} from '../browser/preload-bridge.js';
import { createDesktopNimiAppSession } from '../core/desktop.js';
import { detectShellLocale, getShellCopy } from '../core/i18n.js';
import { hasElectronRuntime } from '../core/renderer-bridge.js';
import {
  buildThemePalette,
  resolveSurfaceTone,
  type NimiShellThemePalette,
} from '../core/theme.js';
import {
  createShellTunnelTransportAdapter,
  extractSdkRemoteTunnelClient,
} from '../core/tunnel-adapter.js';
import type {
  NimiAiSlotAllowedRoute,
  NimiAppScope,
  NimiAppSession,
  NimiAppSessionSnapshot,
  NimiDeclaredAiSlot,
  NimiShellAccessMode,
  NimiShellBootstrap,
  NimiShellElement,
  NimiShellEvents,
  NimiShellLocale,
  NimiShellResolvedTone,
  NimiShellSlotSource,
  NimiShellSlotState,
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
} from '../core/types.js';
import { createWebNimiAppSession } from '../core/web.js';
import {
  registerShellHost,
  unregisterShellHost,
  type NimiShellInternalHost,
} from './shell-registry.js';
import { createCloudModelActions } from './cloud-model-actions.js';
import { attachConstructableSheets, type AdoptedSheetPair } from './styles.js';

type SlotConfig = Pick<NimiAIConfigSnapshot, 'config' | 'revision'> &
  Partial<Pick<NimiAIConfigSnapshot, 'effectiveSelections'>>;

interface SlotCandidateOption {
  readonly cloudTarget?: NimiAIConfigCloudTargetOption;
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly source: Exclude<NimiShellSlotSource, 'unset'>;
  readonly localLoadouts?: readonly NimiAIConfigLocalLoadoutOption[];
  readonly verificationState?: 'verified' | 'unverified';
  readonly capabilityContract: string;
  readonly applyIntent: (
    slot: NimiDeclaredAiSlot,
    existingDefaults?: NimiJsonObject,
  ) => NimiPortableAppAIConfigIntent;
}

interface SlotCandidates {
  readonly options: readonly SlotCandidateOption[];
  readonly connectors: readonly NimiAIConfigCloudConnectorOption[];
  readonly truncated: ReadonlySet<string>;
  readonly search: string;
  readonly cloudError: boolean;
}

function cloudIntent(connectorRef: string, target: NimiCloudModelTarget): SlotCandidateOption['applyIntent'] {
  return (slot, defaults) => createNimiCloudAIConfigCapabilityIntent({
    capabilityContract: slot.capabilityContract,
    connectorRef,
    target,
    requiredFeatures: [...(slot.requiredFeatures ?? [])],
    defaults,
  });
}

const DEFAULT_EMPTY_SNAPSHOT: NimiAppSessionSnapshot = Object.freeze({
  identity: { status: 'signed-out' as const },
  runtime: { status: 'disconnected' as const },
  busy: 'none' as const,
  issue: null,
  pendingRevocation: false,
  webView: null,
});

const SIBLING_SKIP_TAGS = new Set([
  'NIMI-SHELL',
  'NIMI-STATUS-PILL',
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'TEMPLATE',
]);

const DEFAULT_OFFICIAL_WEB_URL = 'https://nimi.ai';

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

function safeExternalUrl(base: string | undefined, path: string): string | undefined {
  const targetBase = base || DEFAULT_OFFICIAL_WEB_URL;
  try {
    const parsedBase = new URL(targetBase);
    const localHttp =
      parsedBase.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsedBase.hostname);
    if (parsedBase.protocol !== 'https:' && !localHttp) return undefined;
    const url = new URL(path, parsedBase);
    if (url.origin !== parsedBase.origin || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function resolveSlotAllowedRoutes(slot: NimiDeclaredAiSlot): ReadonlySet<NimiAiSlotAllowedRoute> {
  if (slot.localOnly) {
    return new Set<NimiAiSlotAllowedRoute>(['local']);
  }
  if (Array.isArray(slot.allowedRoutes) && slot.allowedRoutes.length > 0) {
    return new Set<NimiAiSlotAllowedRoute>(slot.allowedRoutes);
  }
  return new Set<NimiAiSlotAllowedRoute>(['local', 'external', 'cloud']);
}

function isSlotLocalOnly(slot: NimiDeclaredAiSlot): boolean {
  if (slot.localOnly) return true;
  const allowed = resolveSlotAllowedRoutes(slot);
  return allowed.size === 1 && allowed.has('local');
}

function readDefaultsFromIntent(intent: NimiPortableAppAIConfigIntent): NimiJsonObject | undefined {
  const defaults = runtimeAIConfigStructToJson(intent.defaults);
  return Object.keys(defaults).length ? defaults : undefined;
}

function readVoiceIdFromIntent(intent: NimiPortableAppAIConfigIntent | undefined): string | undefined {
  if (!intent) return undefined;
  const defaults = readDefaultsFromIntent(intent);
  if (!defaults) return undefined;
  const candidate = defaults.voiceId ?? defaults.voice ?? defaults.presetVoiceId;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

function externalCandidateId(target: NimiAIConfigExternalTargetOption): string {
  return `external:${target.executorRef}:${target.targetRef}`;
}

function cloudCandidateId(option: NimiAIConfigCloudTargetOption): string {
  return `cloud:${option.connectorRef}:${option.target.modelId}`;
}

function mapSelectionToSlotState(
  slot: NimiDeclaredAiSlot,
  intent: NimiPortableAppAIConfigIntent | undefined,
  selection: NimiAIConfigEffectiveSelection | undefined,
  voices: readonly NimiAppAIConfigPresetVoiceOption[],
): NimiShellSlotState {
  const posture = modelConfigCapabilityPosture(intent, selection);
  const label = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
  const voiceId = readVoiceIdFromIntent(intent);
  const voiceName = voiceId ? voices.find((v) => v.voiceId === voiceId)?.name ?? voiceId : undefined;

  let source: NimiShellSlotSource = 'unset';
  let modelName = '';
  let verificationState: 'verified' | 'unverified' | undefined;

  if (selection?.verificationState === 'verified' || selection?.verificationState === 'unverified') {
    verificationState = selection.verificationState;
  }

  if (selection?.resource?.oneofKind === 'local') {
    source = 'local';
    modelName = selection.resource.local.label || selection.resource.local.loadoutRef;
    if (!verificationState && (selection.resource.local.verificationState === 'verified' || selection.resource.local.verificationState === 'unverified')) {
      verificationState = selection.resource.local.verificationState;
    }
  } else if (selection?.resource?.oneofKind === 'external') {
    source = 'local-service';
    modelName =
      selection.resource.external.target.displayName
      || selection.resource.external.target.modelName
      || selection.resource.external.target.targetRef;
    if (!verificationState && (selection.resource.external.target.verificationState === 'verified' || selection.resource.external.target.verificationState === 'unverified')) {
      verificationState = selection.resource.external.target.verificationState;
    }
  } else if (selection?.resource?.oneofKind === 'cloud') {
    source = 'cloud';
    modelName =
      selection.resource.cloud.target.label
      || selection.resource.cloud.target.target.modelId;
    if (!verificationState && (selection.resource.cloud.target.verificationState === 'verified' || selection.resource.cloud.target.verificationState === 'unverified')) {
      verificationState = selection.resource.cloud.target.verificationState;
    }
  } else if (intent?.route.oneofKind === 'local') {
    source = 'local';
    modelName = '';
  } else if (intent?.route.oneofKind === 'external') {
    source = 'local-service';
    modelName = intent.route.external.targetRef;
  } else if (intent?.route.oneofKind === 'cloud') {
    source = 'cloud';
    const target = intent.route.cloud.target as { modelId?: string } | undefined;
    modelName = target?.modelId || '';
  }

  return Object.freeze({
    slotId: slot.slotId,
    capabilityContract: slot.capabilityContract,
    label,
    modelName,
    source,
    ...(verificationState ? { verificationState } : {}),
    posture,
    ...(isSlotLocalOnly(slot) ? { localOnly: true } : {}),
    ...(voiceId ? { voiceId } : {}),
    ...(voiceName ? { voiceName } : {}),
  });
}

function hasSlotStateChanged(
  previous: NimiShellSlotState | undefined,
  next: NimiShellSlotState | undefined,
): boolean {
  if (!next) return false;
  if (!previous) return true;
  return (
    previous.capabilityContract !== next.capabilityContract
    || previous.label !== next.label
    || previous.modelName !== next.modelName
    || previous.source !== next.source
    || previous.verificationState !== next.verificationState
    || previous.posture !== next.posture
    || previous.localOnly !== next.localOnly
    || previous.voiceId !== next.voiceId
    || previous.voiceName !== next.voiceName
  );
}

const DOCK_STORAGE_KEY = 'nimi:shell:dock-pos:v1';
const DOCK_EXPANDED_WIDTH_PX = 44;
const DOCK_SIZE_PX = 46;
const DOCK_EDGE_MARGIN_PX = 0;
const DOCK_HUB_VIEWPORT_MARGIN_PX = 12;
const DOCK_DEFAULT_Y_RATIO = 0.56;
const DOCK_SAFE_TOP_PX = 56;
const DOCK_SAFE_BOTTOM_PX = 56;
const DOCK_DRAG_THRESHOLD_PX = 5;

function createNimiBrandSvg(doc: Document, className: string, gradId: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', className);

  const defs = doc.createElementNS(ns, 'defs');
  const grad = doc.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', gradId);
  grad.setAttribute('x1', '8%');
  grad.setAttribute('y1', '24%');
  grad.setAttribute('x2', '96%');
  grad.setAttribute('y2', '76%');

  const stop1 = doc.createElementNS(ns, 'stop');
  stop1.setAttribute('offset', '0%');
  stop1.setAttribute('stop-color', '#10E598');
  const stop2 = doc.createElementNS(ns, 'stop');
  stop2.setAttribute('offset', '48%');
  stop2.setAttribute('stop-color', '#00C4F8');
  const stop3 = doc.createElementNS(ns, 'stop');
  stop3.setAttribute('offset', '100%');
  stop3.setAttribute('stop-color', '#1476D4');

  grad.appendChild(stop1);
  grad.appendChild(stop2);
  grad.appendChild(stop3);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const path = doc.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M 6.2 22.4 L 6.2 14.0 C 6.2 8.8 15.8 8.8 15.8 14.0 L 15.8 19.6 C 15.8 24.4 25.4 24.4 25.4 19.6 L 25.4 17.6',
  );
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', `url(#${gradId})`);
  path.setAttribute('stroke-width', '5.1');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);

  const dot = doc.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '25.4');
  dot.setAttribute('cy', '9.3');
  dot.setAttribute('r', '3.35');
  dot.setAttribute('fill', `url(#${gradId})`);
  svg.appendChild(dot);

  return svg;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class NimiShellCustomElement extends HTMLElement implements NimiShellInternalHost {
  static readonly observedAttributes = ['app-id', 'access-mode', 'surface-tone'];

  private readonly root: ShadowRoot;
  private readonly container: HTMLDivElement;
  private sheets: AdoptedSheetPair | null = null;
  private _ready = false;
  private _bootstrap: NimiShellBootstrap = {};
  private _locale: NimiShellLocale = 'en';
  private _themePalette: NimiShellThemePalette = buildThemePalette({ tone: 'light' });
  private _session: NimiAppSession | null = null;
  private _ownsSession = false;
  private _unsubscribeSession: (() => void) | null = null;
  private _snapshot: NimiAppSessionSnapshot = DEFAULT_EMPTY_SNAPSHOT;
  private _lastScope: NimiAppScope | null = null;
  private _lastViewKey: string | null = null;
  private _admittedAccountId: string | null = null;
  private _hadPrivateSession = false;
  private _manualDisconnect = false;
  private _guestModalOpen = false;
  private _dockPopoverOpen = false;
  private _hubActiveSlotId: string | null = null;
  private _dockSide: 'left' | 'right' = 'right';
  private _dockYRatio = DOCK_DEFAULT_Y_RATIO;
  private _dockDragging = false;
  private _dockDragX: number | null = null;
  private _dockDragY: number | null = null;
  private _dockSnapTargetLeftPx: number | null = null;
  private _dockSnapTimer: ReturnType<typeof setTimeout> | null = null;
  private _detachDockDragListeners: (() => void) | null = null;
  private _externalStatusPillCount = 0;
  private _tunnelTransport: NimiShellTunnelTransport | null = null;
  private _tunnelStatus: NimiShellTunnelStatus | null = null;
  private _autoAttachedTunnelScope: NimiAppScope | null = null;
  private _refreshingTunnelStatus = false;
  private _wakingApp = false;
  private _drawerOpen = false;
  private _activeDrawerSlotId: string | null = null;
  private _drawerSearch = '';
  private _drawerLoading = false;
  private _drawerSaving = false;
  private _drawerSeeding = false;
  private _drawerError: string | null = null;
  private _drawerNotice: string | null = null;
  private _slotSnapshots = new Map<string, SlotConfig>();
  private _slotReads = new Map<string, symbol>();
  private _slotStates = new Map<string, NimiShellSlotState>();
  private _slotCandidates = new Map<string, SlotCandidates>();
  private _candidateLoads = new Map<string, symbol>();
  private _slotPresetVoices = new Map<string, readonly NimiAppAIConfigPresetVoiceOption[]>();
  private _slotCacheEpoch = 0;
  private _diagnosticsCopied = false;
  private readonly _internalListeners = new Set<() => void>();
  private readonly _savedSiblingState = new Map<
    HTMLElement,
    { inert: boolean; ariaHidden: string | null }
  >();
  private _siblingsInert = false;
  private _siblingObserver: MutationObserver | null = null;
  private _observedSiblingParent: HTMLElement | null = null;
  private _htmlObserver: MutationObserver | null = null;
  private _mediaQuery: MediaQueryList | null = null;
  private _onMediaChange: (() => void) | null = null;
  private _keyDownTarget: EventTarget | null = null;
  private _onKeyDown: ((event: Event) => void) | null = null;
  private _onWindowResize: (() => void) | null = null;
  private _onDocumentPointerDown: ((event: Event) => void) | null = null;
  private _drawerReturnFocus: { readonly deep: HTMLElement | null; readonly host: HTMLElement | null } | null = null;
  private _guestModalReturnFocus: { readonly deep: HTMLElement | null; readonly host: HTMLElement | null } | null = null;

  /** Optional test hook invoked on account switch instead of `window.location.reload()`. */
  onAccountSwitchReload: (() => void) | null = null;

  declare addEventListener: NimiShellElement['addEventListener'];
  declare removeEventListener: NimiShellElement['removeEventListener'];

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.container = this.ownerDocument.createElement('div');
    this.container.className = 'nimi-shell-portal';
    this.root.appendChild(this.container);
  }

  get ready(): boolean {
    return this._ready;
  }

  get bootstrap(): NimiShellBootstrap {
    return this._bootstrap;
  }

  get locale(): NimiShellLocale {
    return this._locale;
  }

  get resolvedTone(): NimiShellResolvedTone {
    return this._themePalette.tone;
  }

  get themePalette(): NimiShellThemePalette {
    return this._themePalette;
  }

  get scope(): NimiAppScope | null {
    return this._snapshot.runtime.status === 'connected'
      ? this._snapshot.runtime.scope
      : this._snapshot.webView?.scope ?? null;
  }

  get snapshot(): NimiAppSessionSnapshot {
    return this._snapshot;
  }

  get session(): NimiAppSession | null {
    return this._session;
  }

  get tunnelStatus(): NimiShellTunnelStatus | null {
    return this._tunnelStatus;
  }

  get hasExternalStatusPill(): boolean {
    return this._externalStatusPillCount > 0;
  }

  connectedCallback(): void {
    this._bootstrap = this.readBootstrap();
    this._locale = detectShellLocale({
      search: this.ownerDocument.defaultView?.location?.search ?? '',
      htmlLang: this.ownerDocument.documentElement?.getAttribute('lang'),
      navigatorLanguage: this.ownerDocument.defaultView?.navigator?.language,
    });
    this.loadPersistedDockPosition();
    this.computeAndApplyTheme(true);
    this.updateDockLayoutSheet();
    this.installObservers();
    registerShellHost(this.ownerDocument, this);

    // Initialize default slot states from bootstrap declarations immediately.
    this.syncDeclaredSlotDefaults();

    // Auto-create platform session if none has been attached explicitly.
    if (!this._session) {
      const autoSession = this.createAutoSession();
      if (autoSession) {
        this._ownsSession = true;
        this.bindSession(autoSession, true);
      } else {
        this.syncAutoTunnelTransport(this._snapshot);
      }
    } else if (!this._unsubscribeSession) {
      this.bindSession(this._session, false);
    } else {
      this.syncAutoTunnelTransport(this._snapshot);
    }

    this._ready = true;
    this.render();
    this.dispatchEvent(
      new CustomEvent('nimi:ready', {
        bubbles: true,
        composed: true,
        detail: { shell: this, snapshot: this._snapshot },
      }),
    );
  }

  disconnectedCallback(): void {
    this.removeSignedInDock();
    this.restoreSiblingLightDom();
    this.uninstallObservers();
    unregisterShellHost(this.ownerDocument, this);
    this._unsubscribeSession?.();
    this._unsubscribeSession = null;
    if (this._autoAttachedTunnelScope !== null) {
      this._autoAttachedTunnelScope = null;
      this.attachTunnelTransport(null);
    }
    if (this._ownsSession && this._session) {
      this._session.dispose();
      this._session = null;
      this._ownsSession = false;
    }
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this._bootstrap = this.readBootstrap();
    this.computeAndApplyTheme(false);
    this.render();
    this.notifyInternal();
  }

  subscribeInternal(listener: () => void): () => void {
    this._internalListeners.add(listener);
    return () => {
      this._internalListeners.delete(listener);
    };
  }

  private notifyInternal(): void {
    for (const listener of this._internalListeners) {
      listener();
    }
  }

  setExternalStatusPillCount(count: number): void {
    const next = Math.max(0, count);
    if (this._externalStatusPillCount === next) return;
    this._externalStatusPillCount = next;
    if (next > 0) {
      this._dockPopoverOpen = false;
      this._hubActiveSlotId = null;
    }
    this.render();
  }

  getOfficialUrl(path: string): string | undefined {
    const base = this._session?.officialWebBaseUrl ?? this._bootstrap.officialWebBaseUrl;
    return safeExternalUrl(base, path);
  }

  attachSession(session: NimiAppSession, options?: { readonly autoStart?: boolean }): void {
    if (this._session === session) return;
    if (!this._ready) {
      this._bootstrap = this.readBootstrap();
    }
    this._unsubscribeSession?.();
    this._unsubscribeSession = null;
    if (this._ownsSession && this._session) {
      this._session.dispose();
    }
    this._ownsSession = false;
    this.bindSession(session, options?.autoStart ?? true);
  }

  private getPreloadBridge(): NimiShellPreloadBridgeHandle | null {
    const win = this.ownerDocument.defaultView as
      | (Window & { [NIMI_PRELOAD_BRIDGE_KEY]?: NimiShellPreloadBridgeHandle })
      | null;
    return win?.[NIMI_PRELOAD_BRIDGE_KEY] ?? null;
  }

  private hasDeclaredTunnelRoutes(): boolean {
    if (this._bootstrap.remoteAccess?.mode === 'pc-app-tunnel') return true;
    if (Array.isArray(this._bootstrap.remoteAccess?.routes) && this._bootstrap.remoteAccess.routes.length > 0) {
      return true;
    }
    const bridge = this.getPreloadBridge();
    return Boolean(bridge && bridge.routes.length > 0);
  }

  private refreshTunnelStatus(): void {
    const transport = this._tunnelTransport;
    if (!transport?.getStatus || this._refreshingTunnelStatus) return;
    this._refreshingTunnelStatus = true;
    void transport
      .getStatus()
      .then((status) => {
        if (this._tunnelTransport !== transport) return;
        this.setTunnelStatus(status);
      })
      .catch(() => undefined)
      .finally(() => {
        this._refreshingTunnelStatus = false;
      });
  }

  attachTunnelTransport(transport: NimiShellTunnelTransport | null): void {
    this._tunnelTransport = transport;
    const bridge = this.getPreloadBridge();
    bridge?.attachTransport(transport);
    if (!transport) {
      this._refreshingTunnelStatus = false;
      return;
    }
    if (transport.getStatus) {
      this.refreshTunnelStatus();
    }
  }

  getTunnelTransport(): NimiShellTunnelTransport | null {
    return this._tunnelTransport;
  }

  setTunnelStatus(status: NimiShellTunnelStatus | null): void {
    this._tunnelStatus = status;
    this._wakingApp = status?.state === 'waking';
    const bridge = this.getPreloadBridge();
    if (bridge) {
      if (status && status.state !== 'ready') {
        bridge.setUnavailable({
          reasonCode: status.reasonCode || 'TUNNEL_UNAVAILABLE',
          message: status.message || 'App tunnel is currently unavailable.',
        });
      } else if (status?.state === 'ready' || (status === null && this._snapshot.runtime.status === 'connected')) {
        bridge.setUnavailable(null);
      }
    }
    this.render();
    this.notifyInternal();
  }

  getSlotState(slotId: string): NimiShellSlotState | null {
    return this._slotStates.get(slotId) ?? null;
  }

  listSlotStates(): readonly NimiShellSlotState[] {
    return [...this._slotStates.values()];
  }

  openModelDrawer(slotId?: string): void {
    const declared = this.getDeclaredSlots();
    if (declared.length === 0) return;
    const targetSlot = slotId || this._activeDrawerSlotId || declared[0]!.slotId;
    if (!this._drawerOpen || targetSlot !== this._activeDrawerSlotId) this._drawerSearch = '';
    if (!this._drawerOpen) {
      this._drawerReturnFocus = this.captureFocusTarget();
    }
    this._activeDrawerSlotId = targetSlot;
    this._drawerOpen = true;
    this._dockPopoverOpen = false;
    this._hubActiveSlotId = null;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    void this.loadDrawerData(targetSlot);
  }

  closeModelDrawer(): void {
    if (!this._drawerOpen) return;
    const returnFocus = this._drawerReturnFocus;
    this._drawerReturnFocus = null;
    this._drawerOpen = false;
    this._drawerSearch = '';
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    this.restoreFocusTarget(returnFocus);
  }

  private openGuestModal(): void {
    if (this._guestModalOpen) return;
    this._guestModalReturnFocus = this.captureFocusTarget();
    this._guestModalOpen = true;
    this.render();
  }

  private closeGuestModal(): void {
    if (!this._guestModalOpen) return;
    const returnFocus = this._guestModalReturnFocus;
    this._guestModalReturnFocus = null;
    this._guestModalOpen = false;
    this.render();
    this.restoreFocusTarget(returnFocus);
  }

  private isGuestModalActive(): boolean {
    const { identity, issue, pendingRevocation } = this._snapshot;
    return (
      this._guestModalOpen
      && this.getAccessMode() === 'guest-preview'
      && identity.status !== 'signed-in'
      && !pendingRevocation
      && !REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '')
    );
  }

  private captureFocusTarget(): { readonly deep: HTMLElement | null; readonly host: HTMLElement | null } {
    const hostActive = this.ownerDocument.activeElement;
    const host = hostActive instanceof HTMLElement ? hostActive : null;
    let deep: Element | null = hostActive;
    while (deep && deep.shadowRoot && deep.shadowRoot.activeElement) {
      deep = deep.shadowRoot.activeElement;
    }
    return {
      deep: deep instanceof HTMLElement ? deep : null,
      host,
    };
  }

  private restoreFocusTarget(
    saved: { readonly deep: HTMLElement | null; readonly host: HTMLElement | null } | null,
  ): void {
    if (!saved) return;
    const body = this.ownerDocument.body;
    if (saved.deep && saved.deep.isConnected && saved.deep !== body) {
      saved.deep.focus();
      return;
    }
    if (saved.host && saved.host.isConnected && saved.host !== body) {
      if (saved.host === this) {
        const dockTrigger = this.root.querySelector<HTMLElement>('[data-shell-part="dock-trigger"], .dock-pill');
        if (dockTrigger) {
          dockTrigger.focus();
          return;
        }
      } else if (saved.host.shadowRoot) {
        const shadowTrigger = saved.host.shadowRoot.querySelector<HTMLElement>(
          'button.pill-trigger, button, [tabindex]',
        );
        if (shadowTrigger) {
          shadowTrigger.focus();
          return;
        }
      }
      saved.host.focus();
    }
  }

  private handleGlobalKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (this._drawerOpen) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.closeModelDrawer();
      return;
    }
    if (this._dockPopoverOpen) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (this._hubActiveSlotId) {
        this.returnToHubOverview(this._hubActiveSlotId);
      } else {
        this._dockPopoverOpen = false;
        this.render();
        const trigger = this.root.querySelector<HTMLElement>('[data-shell-part="dock-trigger"], .dock-pill');
        trigger?.focus();
      }
      return;
    }
    if (this.isGuestModalActive()) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.closeGuestModal();
    }
  }

  private clearPrivateSlotCaches(): void {
    this._slotCacheEpoch += 1;
    this._slotSnapshots.clear();
    this._slotStates.clear();
    this._slotReads.clear();
    this._slotCandidates.clear();
    this._candidateLoads.clear();
    this._slotPresetVoices.clear();
    this._drawerOpen = false;
    this._hubActiveSlotId = null;
    this._drawerReturnFocus = null;
    this._activeDrawerSlotId = null;
    this._drawerSearch = '';
    this._drawerLoading = false;
    this._drawerSaving = false;
    this._drawerSeeding = false;
    this._drawerError = null;
    this._drawerNotice = null;
    this._hadPrivateSession = false;
    this.syncDeclaredSlotDefaults();
  }

  private async fetchSlotSnapshotAndVoices(
    slot: NimiDeclaredAiSlot,
    capturedScope: NimiAppScope | null = this.scope,
    capturedEpoch: number = this._slotCacheEpoch,
  ): Promise<{ readonly applied: boolean; readonly changed: boolean; readonly state?: NimiShellSlotState }> {
    const client = capturedScope?.client;
    if (!client?.aiConfig) return { applied: false, changed: false };
    const read = Symbol();
    this._slotReads.set(slot.slotId, read);
    const snap = await client.aiConfig.get({ slotId: slot.slotId });
    if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
      return { applied: false, changed: false };
    }
    let voices: readonly NimiAppAIConfigPresetVoiceOption[] | undefined;
    if (slot.capabilityContract === 'audio.synthesize') {
      const voicesRes = await client.aiConfig
        .listOptions({ kind: 'preset-voices', slotId: slot.slotId })
        .catch(() => null);
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
        return { applied: false, changed: false };
      }
      if (voicesRes && voicesRes.kind === 'preset-voices') {
        voices = voicesRes.options;
      }
    }
    // A later read or write can take ownership while this request is in flight.
    if (this._slotReads.get(slot.slotId) !== read) return { applied: false, changed: false };
    const current = this._slotSnapshots.get(slot.slotId);
    if (current && BigInt(snap.revision) < BigInt(current.revision)) return { applied: false, changed: false };
    this._slotSnapshots.set(slot.slotId, snap);
    if (voices) {
      this._slotPresetVoices.set(slot.slotId, voices);
    }
    const projected = this.projectSlotState(slot);
    return { applied: true, changed: projected.changed, state: projected.state };
  }

  private async refreshSlotInternal(slotId: string): Promise<boolean> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId);
    if (!slot || !capturedScope?.client?.aiConfig) return false;
    try {
      const result = await this.fetchSlotSnapshotAndVoices(slot, capturedScope, capturedEpoch);
      if (!result.applied || this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
        return false;
      }
      this.render();
      this.notifyInternal();
      if (result.changed && result.state) {
        this.dispatchEvent(
          new CustomEvent('nimi:slot-change', {
            bubbles: true,
            composed: true,
            detail: { slotId: slot.slotId, slot: result.state },
          }),
        );
        return true;
      }
    } catch {
      // Keep previous slot projection on transient read failure.
    }
    return false;
  }

  async refreshSlot(slotId: string): Promise<void> {
    await this.refreshSlotInternal(slotId);
  }

  private async refreshSlotsInternal(): Promise<ReadonlySet<string>> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const emitted = new Set<string>();
    const client = capturedScope?.client;
    if (!client?.aiConfig) return emitted;
    const declared = this.getDeclaredSlots();
    const results = await Promise.allSettled(
      declared.map((slot) => this.fetchSlotSnapshotAndVoices(slot, capturedScope, capturedEpoch)),
    );
    if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
      return emitted;
    }
    this.syncDeclaredSlotDefaults();
    this.render();
    this.notifyInternal();
    for (let i = 0; i < declared.length; i += 1) {
      const slot = declared[i]!;
      const result = results[i];
      if (result?.status === 'fulfilled' && result.value.applied && result.value.changed && result.value.state) {
        emitted.add(slot.slotId);
        this.dispatchEvent(
          new CustomEvent('nimi:slot-change', {
            bubbles: true,
            composed: true,
            detail: { slotId: slot.slotId, slot: result.value.state },
          }),
        );
      }
    }
    return emitted;
  }

  async refreshSlots(): Promise<void> {
    await this.refreshSlotsInternal();
  }

  async seedSlotsFromAccountDefault(): Promise<void> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const client = capturedScope?.client;
    if (!client?.aiConfig || typeof client.aiConfig.seedFromAccountDefault !== 'function') return;
    const declared = this.getDeclaredSlots();
    if (declared.length === 0) return;

    this._drawerSeeding = true;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    try {
      const seedResult = await client.aiConfig.seedFromAccountDefault({
        slots: declared.map((slot) => ({
          slotId: slot.slotId,
          capabilityContracts: [slot.capabilityContract],
          ...(isSlotLocalOnly(slot) ? { routePolicy: 'local-only' as const } : {}),
        })),
      });
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      const emitted = await this.refreshSlotsInternal();
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      if (seedResult.seededSlots.length > 0) {
        this._drawerNotice = getShellCopy(this._locale).accountDefaultsApplied;
      }
      for (const seededSlotId of seedResult.seededSlots) {
        if (emitted.has(seededSlotId)) continue;
        const updated = this._slotStates.get(seededSlotId);
        if (updated) {
          this.dispatchEvent(
            new CustomEvent('nimi:slot-change', {
              bubbles: true,
              composed: true,
              detail: { slotId: seededSlotId, slot: updated },
            }),
          );
        }
      }
    } catch {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerError = getShellCopy(this._locale).accountDefaultsApplyFailed;
      }
    } finally {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerSeeding = false;
        this.render();
        this.notifyInternal();
      }
    }
  }

  private async acceptSlotWrite(
    slot: NimiDeclaredAiSlot,
    receipt: Pick<SlotConfig, 'config' | 'revision'>,
    scope: NimiAppScope | null,
    epoch: number,
  ): Promise<void> {
    this._slotReads.delete(slot.slotId);
    this._slotSnapshots.set(slot.slotId, { config: receipt.config, revision: receipt.revision });
    this.projectSlotState(slot);
    this.render();
    this.notifyInternal();
    const emitted = await this.refreshSlotInternal(slot.slotId);
    if (this.scope !== scope || this._slotCacheEpoch !== epoch || emitted) return;
    const state = this._slotStates.get(slot.slotId);
    if (state) {
      this.dispatchEvent(new CustomEvent('nimi:slot-change', {
        bubbles: true, composed: true, detail: { slotId: slot.slotId, slot: state },
      }));
    }
  }

  async selectSlotCandidate(slotId: string, candidateId: string): Promise<void> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const client = capturedScope?.client;
    if (!client?.aiConfig) return;
    const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId);
    if (!slot) return;
    let candidates = this._slotCandidates.get(slotId);
    if (!candidates) {
      await this.loadCandidatesForSlot(slot, capturedScope, capturedEpoch);
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      candidates = this._slotCandidates.get(slotId);
    }
    const candidate = candidates?.options.find((entry) => entry.id === candidateId);
    if (!candidate || candidate.cloudTarget?.state === 'blocked') return;

    await this.saveSlotChoice(slot, candidate.applyIntent);
  }

  private async saveSlotChoice(
    slot: NimiDeclaredAiSlot,
    applyIntent: SlotCandidateOption['applyIntent'],
    direct = false,
  ): Promise<boolean> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const client = capturedScope?.client;
    if (!client?.aiConfig || this._drawerSaving || this._drawerSeeding) return false;
    this._drawerSaving = true;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    try {
      let slotSnapshot = this._slotSnapshots.get(slot.slotId);
      if (!slotSnapshot) {
        slotSnapshot = await client.aiConfig.get({ slotId: slot.slotId });
        if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return false;
        this._slotSnapshots.set(slot.slotId, slotSnapshot);
      }
      const existingIntents = [...(slotSnapshot.config?.capabilities ?? [])];
      const existingIndex = existingIntents.findIndex(
        (intent) => intent.capabilityContract === slot.capabilityContract,
      );
      const existingDefaults = existingIndex >= 0 ? readDefaultsFromIntent(existingIntents[existingIndex]!) : undefined;
      const nextIntent = applyIntent(slot, existingDefaults);
      if (existingIndex >= 0) {
        existingIntents[existingIndex] = nextIntent;
      } else {
        existingIntents.push(nextIntent);
      }

      const result = await client.aiConfig.overwrite({
        slotId: slot.slotId,
        expectedRevision: slotSnapshot.revision,
        capabilities: existingIntents,
      });
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return false;
      if (result.outcome === 'conflict') {
        this._drawerError = getShellCopy(this._locale).modelRevisionConflict;
        await this.refreshSlotInternal(slot.slotId);
        return false;
      }
      await this.acceptSlotWrite(slot, result, capturedScope, capturedEpoch);
      return true;
    } catch (error) {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        const copy = getShellCopy(this._locale);
        const { actionHint, reasonCode } = extractNimiErrorFields(error);
        this._drawerError = actionHint === 'configure_azure_model_deployment' || actionHint === 'configure_bedrock_model_invocation'
          ? copy.cloudBindingRequired
          : direct && (reasonCode === 'AI_CONFIG_INVALID' || reasonCode === 'ai-config-invalid')
            ? copy.directModelInvalid
            : copy.modelSaveFailed;
      }
      return false;
    } finally {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerSaving = false;
        this.render();
        this.notifyInternal();
      }
    }
  }

  async selectSlotVoice(slotId: string, voiceId: string): Promise<void> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const client = capturedScope?.client;
    if (!client?.aiConfig) return;
    const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId);
    if (!slot) return;
    this._drawerSaving = true;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    try {
      let slotSnapshot = this._slotSnapshots.get(slot.slotId);
      if (!slotSnapshot) {
        slotSnapshot = await client.aiConfig.get({ slotId: slot.slotId });
        if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
        this._slotSnapshots.set(slot.slotId, slotSnapshot);
      }
      const existingIntents = [...(slotSnapshot.config?.capabilities ?? [])];
      const existingIndex = existingIntents.findIndex(
        (intent) => intent.capabilityContract === slot.capabilityContract,
      );
      const baseIntent =
        existingIndex >= 0
          ? existingIntents[existingIndex]!
          : createNimiLocalAIConfigCapabilityIntent({
              capabilityContract: slot.capabilityContract,
              requiredFeatures: [...(slot.requiredFeatures ?? [])],
            });
      const existingDefaults = readDefaultsFromIntent(baseIntent) ?? {};
      const nextDefaults: Record<string, NimiJsonValue> = { ...existingDefaults };
      if (voiceId) {
        nextDefaults.voiceId = voiceId;
      } else {
        delete nextDefaults.voiceId;
      }
      const nextIntent: NimiPortableAppAIConfigIntent = {
        capabilityContract: baseIntent.capabilityContract,
        requiredFeatures: [...baseIntent.requiredFeatures],
        route: baseIntent.route,
        ...(Object.keys(nextDefaults).length > 0
          ? {
              defaults: nimiRuntimeJsonToProtoStruct(nextDefaults),
            }
          : {}),
      };
      if (existingIndex >= 0) existingIntents[existingIndex] = nextIntent;
      else existingIntents.push(nextIntent);

      const result = await client.aiConfig.overwrite({
        slotId: slot.slotId,
        expectedRevision: slotSnapshot.revision,
        capabilities: existingIntents,
      });
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      if (result.outcome === 'conflict') {
        this._drawerError = getShellCopy(this._locale).modelRevisionConflict;
        await this.refreshSlotInternal(slot.slotId);
        return;
      }
      await this.acceptSlotWrite(slot, result, capturedScope, capturedEpoch);
    } catch {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerError = getShellCopy(this._locale).modelSaveFailed;
      }
    } finally {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerSaving = false;
        this.render();
        this.notifyInternal();
      }
    }
  }

  triggerSignIn(): void {
    if (!this._session || this._session.account.kind !== 'app-session') return;
    this._manualDisconnect = false;
    void this._session.account.signIn();
  }

  triggerSignOut(): void {
    if (!this._session || this._session.account.kind !== 'app-session') return;
    this._manualDisconnect = true;
    this._dockPopoverOpen = false;
    this._autoAttachedTunnelScope = null;
    this._tunnelStatus = null;
    this._wakingApp = false;
    this.attachTunnelTransport(null);
    this.getPreloadBridge()?.setUnavailable({
      reasonCode: 'TUNNEL_SIGNED_OUT',
      message: 'Signed out of Nimi.',
    });
    this.clearPrivateSlotCaches();
    this.render();
    this.notifyInternal();
    void this._session.account.signOut();
  }

  triggerConnect(): void {
    if (!this._session) return;
    this._manualDisconnect = false;
    void this._session.connectRuntime();
  }

  triggerDisconnect(): void {
    if (!this._session) return;
    this._manualDisconnect = true;
    this._dockPopoverOpen = false;
    this._autoAttachedTunnelScope = null;
    this._tunnelStatus = null;
    this._wakingApp = false;
    this.attachTunnelTransport(null);
    this.getPreloadBridge()?.setUnavailable({
      reasonCode: 'TUNNEL_DISCONNECTED',
      message: 'Disconnected from your Nimi PC.',
    });
    this._session.disconnectRuntime();
    this.dispatchEvent(
      new CustomEvent('nimi:disconnected', {
        bubbles: true,
        composed: true,
        detail: { manual: true, retained: false },
      }),
    );
  }

  triggerOpenAccountOwner(): void {
    if (!this._session || this._session.account.kind !== 'home-managed') return;
    void this._session.account.openAccountOwner();
  }

  triggerCheckAgain(): void {
    if (this._tunnelStatus && this._tunnelTransport?.getStatus) {
      void this._tunnelTransport
        .getStatus()
        .then((status) => this.setTunnelStatus(status))
        .catch(() => undefined);
    }
    if (!this._session) return;
    if (this._snapshot.identity.status === 'signed-in' && this._snapshot.runtime.status !== 'connected') {
      void this._session.connectRuntime();
      return;
    }
    void this._session.recheck();
  }

  async copyDiagnostics(text: string): Promise<boolean> {
    try {
      const clipboard = this.ownerDocument.defaultView?.navigator?.clipboard;
      if (clipboard?.writeText) {
        await clipboard.writeText(text);
        this._diagnosticsCopied = true;
        this.render();
        setTimeout(() => {
          this._diagnosticsCopied = false;
          this.render();
        }, 2000);
        return true;
      }
    } catch {
      // Clipboard write unavailable.
    }
    return false;
  }

  syncTheme(): void {
    this.computeAndApplyTheme(false);
    this.notifyInternal();
  }

  private readBootstrap(): NimiShellBootstrap {
    const fromScript = readBootstrapFromDocument(this.ownerDocument) ?? {};
    const attrAppId = this.getAttribute('app-id')?.trim();
    const attrAccessMode = this.getAttribute('access-mode')?.trim();
    const attrSurfaceTone = this.getAttribute('surface-tone')?.trim();
    const accessMode: NimiShellAccessMode | undefined =
      attrAccessMode === 'auth-required' || attrAccessMode === 'guest-preview'
        ? attrAccessMode
        : fromScript.accessMode === 'auth-required' || fromScript.accessMode === 'guest-preview'
          ? fromScript.accessMode
          : undefined;
    const surfaceTone =
      attrSurfaceTone === 'light' || attrSurfaceTone === 'dark' || attrSurfaceTone === 'auto'
        ? attrSurfaceTone
        : fromScript.surfaceTone;
    return Object.freeze({
      ...fromScript,
      ...(attrAppId ? { appId: attrAppId } : {}),
      ...(accessMode ? { accessMode } : {}),
      ...(surfaceTone ? { surfaceTone } : {}),
    });
  }

  private createAutoSession(): NimiAppSession | null {
    if (hasElectronRuntime()) {
      return createDesktopNimiAppSession();
    }
    const b = this._bootstrap;
    if (b.appId && b.clientId && b.realmEnvironmentId) {
      const origin = this.ownerDocument.defaultView?.location?.origin || '';
      const realmBaseUrl = b.realmBaseUrl || origin;
      const officialWebBaseUrl = b.officialWebBaseUrl || DEFAULT_OFFICIAL_WEB_URL;
      const redirectUri = b.redirectUri || (origin ? `${origin}/` : '');
      const hasTunnel =
        b.remoteAccess?.mode === 'pc-app-tunnel'
        || Boolean(b.remoteAccess?.routes?.length);
      if (realmBaseUrl && redirectUri) {
        return createWebNimiAppSession({
          appId: b.appId,
          clientId: b.clientId,
          realmBaseUrl,
          officialWebBaseUrl,
          realmEnvironmentId: b.realmEnvironmentId,
          redirectUri,
          credentialMode: b.credentialMode ?? 'same-origin-cookie',
          localDev: b.localDev,
          language: this._locale,
          ...(b.remoteAccess ? { remoteAccess: b.remoteAccess } : {}),
          ...(hasTunnel ? { enableTunnel: true } : {}),
        });
      }
    }
    return null;
  }

  private bindSession(session: NimiAppSession, autoStart: boolean): void {
    this._session = session;
    this.handleSnapshotUpdate(session.getSnapshot());
    this._unsubscribeSession = session.subscribe(() => {
      this.handleSnapshotUpdate(session.getSnapshot());
    });
    if (autoStart) {
      void session.start();
    }
  }

  private syncAutoTunnelTransport(next: NimiAppSessionSnapshot): void {
    const bridge = this.getPreloadBridge();
    if (next.runtime.status === 'connected') {
      const sdkTunnel = extractSdkRemoteTunnelClient(next.runtime.scope.client);
      if (sdkTunnel && this.hasDeclaredTunnelRoutes()) {
        if (this._autoAttachedTunnelScope !== next.runtime.scope) {
          this._autoAttachedTunnelScope = next.runtime.scope;
          const adapter = createShellTunnelTransportAdapter(sdkTunnel, {
            pcDisplayName: next.runtime.displayName,
            getCurrentStatus: () => this._tunnelStatus,
            onUnavailable: () => this.refreshTunnelStatus(),
          });
          this.attachTunnelTransport(adapter);
        }
      } else if (!this._tunnelTransport && this.hasDeclaredTunnelRoutes()) {
        bridge?.setUnavailable({
          reasonCode: 'TUNNEL_UNAVAILABLE',
          message: 'App tunnel transport is unavailable.',
        });
      }
      if (this._tunnelStatus && this._tunnelStatus.state !== 'ready') {
        bridge?.setUnavailable({
          reasonCode: this._tunnelStatus.reasonCode || 'TUNNEL_UNAVAILABLE',
          message: this._tunnelStatus.message || 'App tunnel is currently unavailable.',
        });
      } else if (this._tunnelTransport) {
        bridge?.setUnavailable(null);
      }
      return;
    }

    if (this._autoAttachedTunnelScope !== null || this._tunnelTransport !== null) {
      this._autoAttachedTunnelScope = null;
      this._tunnelStatus = null;
      this._wakingApp = false;
      this.attachTunnelTransport(null);
    }

    if (!bridge) return;
    const waitingForInitialRestore =
      next.identity.status === 'checking'
      || (next.runtime.status === 'connecting' && next.runtime.stage !== 'awaiting-pc-approval');
    if (waitingForInitialRestore) {
      return;
    }
    const reasonCode =
      next.issue?.reasonCode
      || (next.runtime.status === 'connecting' && next.runtime.stage === 'awaiting-pc-approval'
        ? 'AWAITING_PC_APPROVAL'
        : next.identity.status === 'signed-out'
          ? (this._manualDisconnect ? 'TUNNEL_SIGNED_OUT' : 'TUNNEL_AUTH_REQUIRED')
          : this._manualDisconnect
            ? 'TUNNEL_DISCONNECTED'
            : next.runtime.status === 'recovering'
              ? 'TUNNEL_RECONNECTING'
              : 'TUNNEL_UNAVAILABLE');
    const message =
      next.issue?.message
      || (next.identity.status === 'signed-out'
        ? 'Sign in and connect your Nimi PC to use this App.'
        : 'App tunnel is currently unavailable.');
    bridge.setUnavailable({ reasonCode, message });
  }

  private handleSnapshotUpdate(next: NimiAppSessionSnapshot): void {
    const previous = this._snapshot;
    this._snapshot = next;

    // Detect account switch between two distinct admitted accounts across the entire document lifetime -> reload page.
    // `_admittedAccountId` is monotonic for the document lifetime and NEVER reset on sign-out or revocation!
    if (next.identity.status === 'signed-in' && next.identity.user?.accountId) {
      if (this._admittedAccountId !== null && this._admittedAccountId !== next.identity.user.accountId) {
        this.applySiblingLightDomInert(true);
        this.attachTunnelTransport(null);
        this.getPreloadBridge()?.setUnavailable({
          reasonCode: 'ACCOUNT_SWITCHED',
          message: 'Account switched; reloading document.',
        });
        if (this.onAccountSwitchReload) {
          this.onAccountSwitchReload();
        } else {
          this.ownerDocument.defaultView?.location?.reload();
        }
        return;
      }
      if (this._admittedAccountId === null) {
        this._admittedAccountId = next.identity.user.accountId;
      }
    }

    const nextScope =
      next.runtime.status === 'connected'
        ? next.runtime.scope
        : next.webView?.scope ?? null;
    const nextViewKey =
      next.webView?.viewKey
      ?? (next.runtime.status === 'connected' ? next.runtime.scope.viewKey : null);

    if (next.runtime.status === 'connected') {
      this._hadPrivateSession = true;
      this._guestModalOpen = false;
      this._guestModalReturnFocus = null;
    }
    this.syncAutoTunnelTransport(next);

    // Unified revocation / pause detection (applies identically to auth-required and guest-preview)
    const reasonCode = next.issue?.reasonCode;
    const revokedOrPaused =
      REVOCATION_REASON_CODES.has(reasonCode ?? '')
      || (this._hadPrivateSession && next.identity.status === 'signed-out' && !this._manualDisconnect);

    const transitionedToSignedOut =
      next.identity.status === 'signed-out'
      && (previous.identity.status !== 'signed-out'
        || this._slotSnapshots.size > 0
        || this._slotCandidates.size > 0
        || this._slotPresetVoices.size > 0
        || this._drawerOpen
        || this._hadPrivateSession);

    if (revokedOrPaused) {
      // NEVER reset `this._admittedAccountId`: a subsequent sign-in by a different account must reload!
      this.clearPrivateSlotCaches();
      this._dockPopoverOpen = false;
      this._autoAttachedTunnelScope = null;
      this._tunnelStatus = null;
      this._wakingApp = false;
      this.attachTunnelTransport(null);
      this.getPreloadBridge()?.setUnavailable({
        reasonCode: reasonCode || 'RUNTIME_CLIENT_SOURCE_PAUSED',
        message: next.issue?.message || 'App tunnel access is paused or revoked.',
      });
      this.dispatchEvent(
        new CustomEvent('nimi:revoked', {
          bubbles: true,
          composed: true,
          detail: { reasonCode },
        }),
      );
    } else {
      if (transitionedToSignedOut) {
        // NEVER reset `this._admittedAccountId`: a subsequent sign-in by a different account must reload!
        this.clearPrivateSlotCaches();
        this._dockPopoverOpen = false;
      }
      if (
        previous.runtime.status === 'connected'
        && next.runtime.status !== 'connected'
        && !this._manualDisconnect
      ) {
        const retained = Boolean(next.webView);
        this.dispatchEvent(
          new CustomEvent('nimi:disconnected', {
            bubbles: true,
            composed: true,
            detail: { manual: false, retained },
          }),
        );
      }
    }

    if (nextScope !== this._lastScope || nextViewKey !== this._lastViewKey) {
      if (nextScope !== this._lastScope) {
        this._drawerSeeding = false;
        this._drawerSaving = false;
        this._drawerLoading = false;
      }
      this._lastScope = nextScope;
      this._lastViewKey = nextViewKey;
      this.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          bubbles: true,
          composed: true,
          detail: { scope: nextScope, viewKey: nextViewKey },
        }),
      );
      if (nextScope) {
        void this.refreshSlots();
      }
    }

    this.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        bubbles: true,
        composed: true,
        detail: { snapshot: next },
      }),
    );

    this.render();
    this.notifyInternal();
  }

  private getAccessMode(): NimiShellAccessMode {
    return this._bootstrap.accessMode === 'guest-preview' ? 'guest-preview' : 'auth-required';
  }

  private isLightDomBlocked(): boolean {
    const mode = this.getAccessMode();
    const { identity, runtime, webView, pendingRevocation, issue } = this._snapshot;
    if (pendingRevocation) return true;
    if (REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '')) {
      return true;
    }
    if (
      this._tunnelStatus
      && (this._tunnelStatus.state === 'app-not-running'
        || this._tunnelStatus.state === 'waking'
        || this._tunnelStatus.state === 'wake-failed'
        || this._tunnelStatus.state === 'unavailable')
    ) {
      return true;
    }
    if (identity.status === 'signed-in') {
      // Connected OR retained webView (transient disconnect) keeps Light DOM live & interactive!
      if (runtime.status === 'connected') return false;
      if (webView !== null) return false;
      return true;
    }
    if (mode === 'guest-preview') {
      return this._guestModalOpen;
    }
    return true;
  }

  private markSiblingInert(child: Element): void {
    if (child === this || SIBLING_SKIP_TAGS.has(child.tagName)) return;
    const el = child as HTMLElement;
    if (!this._savedSiblingState.has(el)) {
      this._savedSiblingState.set(el, {
        inert: Boolean((el as HTMLElement & { inert?: boolean }).inert),
        ariaHidden: el.getAttribute('aria-hidden'),
      });
    }
    (el as HTMLElement & { inert: boolean }).inert = true;
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  }

  private ensureSiblingObserver(parent: HTMLElement): void {
    if (typeof MutationObserver !== 'function') return;
    if (this._siblingObserver && this._observedSiblingParent === parent) return;
    this.stopSiblingObserver();
    this._observedSiblingParent = parent;
    this._siblingObserver = new MutationObserver((records) => {
      if (!this._siblingsInert) return;
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            this.markSiblingInert(node as Element);
          }
        }
      }
    });
    this._siblingObserver.observe(parent, { childList: true });
  }

  private stopSiblingObserver(): void {
    this._siblingObserver?.disconnect();
    this._siblingObserver = null;
    this._observedSiblingParent = null;
  }

  private applySiblingLightDomInert(shouldBeInert: boolean): void {
    if (!shouldBeInert) {
      this.stopSiblingObserver();
      if (this._siblingsInert || this._savedSiblingState.size > 0) {
        this.restoreSiblingLightDom();
      }
      return;
    }
    const parent = this.parentElement;
    if (!parent) return;
    for (const child of Array.from(parent.children)) {
      this.markSiblingInert(child);
    }
    this._siblingsInert = true;
    this.ensureSiblingObserver(parent);
  }

  private restoreSiblingLightDom(): void {
    this.stopSiblingObserver();
    for (const [el, saved] of this._savedSiblingState) {
      (el as HTMLElement & { inert: boolean }).inert = saved.inert;
      if (!saved.inert) el.removeAttribute('inert');
      if (saved.ariaHidden === null) el.removeAttribute('aria-hidden');
      else el.setAttribute('aria-hidden', saved.ariaHidden);
    }
    this._savedSiblingState.clear();
    this._siblingsInert = false;
  }

  private readHostCssVar(name: string): string {
    const win = this.ownerDocument.defaultView;
    if (!win || typeof win.getComputedStyle !== 'function') return '';
    try {
      const own = win.getComputedStyle(this).getPropertyValue(name).trim();
      if (own) return own;
      const rootEl = this.ownerDocument.documentElement;
      if (rootEl) {
        return win.getComputedStyle(rootEl).getPropertyValue(name).trim();
      }
    } catch {
      // Ignore computed style failure in detached environments.
    }
    return '';
  }

  private computeAndApplyTheme(initial: boolean): void {
    const cssTone = this.readHostCssVar('--nimi-shell-tone');
    const cssAccent = this.readHostCssVar('--nimi-shell-accent');
    const cssRadius = this.readHostCssVar('--nimi-shell-radius');
    const cssZIndex = this.readHostCssVar('--nimi-shell-z-index');

    const tone = resolveSurfaceTone({
      cssVarTone: cssTone,
      attrTone: this.getAttribute('surface-tone'),
      bootstrapTone: this._bootstrap.surfaceTone,
      hostScheme: this.ownerDocument.documentElement.dataset.nimiScheme
        ?? (this.ownerDocument.documentElement.classList.contains('dark') ? 'dark' : null),
    });
    this._themePalette = buildThemePalette({
      tone,
      accent: cssAccent,
      radius: cssRadius,
      zIndex: cssZIndex,
    });
    if (initial || !this.sheets) {
      this.sheets = attachConstructableSheets(this.root, 'shell', this._themePalette);
    } else {
      this.sheets.updateTheme(this._themePalette);
    }
  }

  private installObservers(): void {
    const doc = this.ownerDocument;
    const html = doc.documentElement;
    if (typeof MutationObserver === 'function' && html) {
      this._htmlObserver = new MutationObserver(() => {
        const nextLocale = detectShellLocale({
          search: doc.defaultView?.location?.search ?? '',
          htmlLang: html.getAttribute('lang'),
          navigatorLanguage: doc.defaultView?.navigator?.language,
        });
        const localeChanged = nextLocale !== this._locale;
        if (localeChanged) {
          this._locale = nextLocale;
        }
        this.computeAndApplyTheme(false);
        if (localeChanged) {
          this.render();
        }
        this.notifyInternal();
      });
      this._htmlObserver.observe(html, {
        attributes: true,
        attributeFilter: ['lang', 'class', 'style', 'data-nimi-scheme'],
      });
    }

    const win = doc.defaultView;
    if (win && typeof win.matchMedia === 'function') {
      try {
        this._mediaQuery = win.matchMedia('(prefers-color-scheme: dark)');
        this._onMediaChange = () => {
          this.computeAndApplyTheme(false);
          this.notifyInternal();
        };
        this._mediaQuery.addEventListener?.('change', this._onMediaChange);
      } catch {
        // Ignore matchMedia listener errors.
      }
    }

    const keyTarget: EventTarget = win ?? doc;
    this._keyDownTarget = keyTarget;
    this._onKeyDown = (event: Event) => {
      this.handleGlobalKeyDown(event as KeyboardEvent);
    };
    keyTarget.addEventListener('keydown', this._onKeyDown, true);
    this.root.addEventListener('keydown', this._onKeyDown, true);

    if (win) {
      this._onWindowResize = () => this.updateDockLayoutSheet();
      win.addEventListener('resize', this._onWindowResize);
    }

    this._onDocumentPointerDown = (event: Event) => {
      if (!this._dockPopoverOpen) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const dock = this.root.querySelector('[data-shell-part="floating-dock"]');
      if (dock && path.includes(dock)) return;
      this._dockPopoverOpen = false;
      this._hubActiveSlotId = null;
      this._drawerError = null;
      this._drawerNotice = null;
      this.render();
    };
    doc.addEventListener('pointerdown', this._onDocumentPointerDown, true);
  }

  private uninstallObservers(): void {
    this.stopSiblingObserver();
    this._htmlObserver?.disconnect();
    this._htmlObserver = null;
    if (this._mediaQuery && this._onMediaChange) {
      this._mediaQuery.removeEventListener?.('change', this._onMediaChange);
    }
    this._mediaQuery = null;
    this._onMediaChange = null;
    if (this._keyDownTarget && this._onKeyDown) {
      this._keyDownTarget.removeEventListener('keydown', this._onKeyDown, true);
    }
    if (this._onKeyDown) {
      this.root.removeEventListener('keydown', this._onKeyDown, true);
    }
    this._keyDownTarget = null;
    this._onKeyDown = null;
    const win = this.ownerDocument.defaultView;
    if (win && this._onWindowResize) {
      win.removeEventListener('resize', this._onWindowResize);
    }
    this._onWindowResize = null;
    if (this._onDocumentPointerDown) {
      this.ownerDocument.removeEventListener('pointerdown', this._onDocumentPointerDown, true);
    }
    this._onDocumentPointerDown = null;
    this._detachDockDragListeners?.();
    this._detachDockDragListeners = null;
  }

  private getViewportMetrics(): { readonly width: number; readonly height: number } {
    const win = this.ownerDocument.defaultView;
    const width = win && Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280;
    const height = win && Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 800;
    return { width, height };
  }

  private computeClampedDockTop(viewportHeight: number): number {
    const minTop = Math.min(DOCK_SAFE_TOP_PX, Math.max(12, viewportHeight - DOCK_SIZE_PX - 12));
    const maxTop = Math.max(minTop, viewportHeight - DOCK_SAFE_BOTTOM_PX - DOCK_SIZE_PX);
    const raw = this._dockYRatio * viewportHeight;
    return Math.round(Math.max(minTop, Math.min(maxTop, raw)));
  }

  private loadPersistedDockPosition(): void {
    const win = this.ownerDocument.defaultView;
    if (!win) return;
    try {
      const raw = win.localStorage?.getItem(DOCK_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { side?: unknown; yRatio?: unknown };
      if (parsed.side === 'left' || parsed.side === 'right') {
        this._dockSide = parsed.side;
      }
      if (typeof parsed.yRatio === 'number' && Number.isFinite(parsed.yRatio)) {
        this._dockYRatio = Math.max(0.06, Math.min(0.92, parsed.yRatio));
      }
    } catch {
      // Ignore unavailable or malformed localStorage.
    }
  }

  private savePersistedDockPosition(): void {
    const win = this.ownerDocument.defaultView;
    if (!win) return;
    try {
      win.localStorage?.setItem(
        DOCK_STORAGE_KEY,
        JSON.stringify({ side: this._dockSide, yRatio: Number(this._dockYRatio.toFixed(4)) }),
      );
    } catch {
      // Ignore storage quota / privacy restrictions.
    }
  }

  private updateDockLayoutSheet(): void {
    if (!this.sheets) return;
    const { width, height } = this.getViewportMetrics();
    if (this._dockDragging && this._dockDragX !== null && this._dockDragY !== null) {
      const clampedX = Math.max(4, Math.min(width - DOCK_SIZE_PX - 4, this._dockDragX));
      const clampedY = Math.max(12, Math.min(height - DOCK_SIZE_PX - 12, this._dockDragY));
      this.sheets.updateDockLayout({
        topPx: clampedY,
        leftPx: clampedX,
        rightPx: null,
        bottomPx: null,
      });
      return;
    }

    if (this._snapshot.identity.status !== 'signed-in') {
      this.sheets.updateDockLayout({
        topPx: null,
        leftPx: null,
        rightPx: 16,
        bottomPx: 16,
      });
      return;
    }

    const topPx = this.computeClampedDockTop(height);
    const below = height - topPx - DOCK_SIZE_PX;
    const panel = this.container.querySelector('.dock-hub');
    panel?.setAttribute('data-open-dir', topPx >= below ? 'up' : 'down');
    const hubMaxHeightPx = Math.max(0, Math.max(topPx, below) - DOCK_HUB_VIEWPORT_MARGIN_PX - 10);
    if (this._dockSnapTargetLeftPx !== null) {
      this.sheets.updateDockLayout({
        topPx,
        leftPx: this._dockSnapTargetLeftPx,
        rightPx: null,
        bottomPx: null,
        hubMaxHeightPx,
      });
      return;
    }
    this.sheets.updateDockLayout({
      topPx,
      leftPx: this._dockSide === 'left' ? DOCK_EDGE_MARGIN_PX : null,
      rightPx: this._dockSide === 'right' ? DOCK_EDGE_MARGIN_PX : null,
      bottomPx: null,
      hubMaxHeightPx,
    });
  }

  private getDeclaredSlots(): readonly NimiDeclaredAiSlot[] {
    if (Array.isArray(this._bootstrap.aiSlots)) {
      return this._bootstrap.aiSlots;
    }
    if (this._slotSnapshots.size > 0) {
      const derived: NimiDeclaredAiSlot[] = [];
      for (const [slotId, snap] of this._slotSnapshots.entries()) {
        const firstCap = snap.config?.capabilities?.[0]?.capabilityContract ?? 'text.generate';
        derived.push({ slotId, capabilityContract: firstCap });
      }
      return derived;
    }
    return [];
  }

  private syncDeclaredSlotDefaults(): void {
    for (const slot of this.getDeclaredSlots()) {
      if (!this._slotStates.has(slot.slotId)) {
        const voices = this._slotPresetVoices.get(slot.slotId) ?? [];
        this._slotStates.set(
          slot.slotId,
          mapSelectionToSlotState(slot, undefined, undefined, voices),
        );
      }
    }
  }

  private projectSlotState(slot: NimiDeclaredAiSlot): {
    readonly state: NimiShellSlotState;
    readonly changed: boolean;
  } {
    const previous =
      this._slotStates.get(slot.slotId)
      ?? mapSelectionToSlotState(slot, undefined, undefined, []);
    const snapshot = this._slotSnapshots.get(slot.slotId);
    const intents = snapshot?.config?.capabilities ?? [];
    const selections = snapshot?.effectiveSelections ?? [];
    const intent = intents.find((entry) => entry.capabilityContract === slot.capabilityContract);
    const selection = selections.find((entry) => entry.capabilityContract === slot.capabilityContract);
    const voices = this._slotPresetVoices.get(slot.slotId) ?? [];
    const next = mapSelectionToSlotState(slot, intent, selection, voices);
    this._slotStates.set(slot.slotId, next);
    return { state: next, changed: hasSlotStateChanged(previous, next) };
  }

  private async loadDrawerData(slotId: string): Promise<void> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    this._drawerLoading = true;
    this.render();
    try {
      await this.refreshSlotsInternal();
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId) ?? this.getDeclaredSlots()[0];
      if (slot) {
        await this.loadCandidatesForSlot(slot, capturedScope, capturedEpoch);
      }
    } finally {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        this._drawerLoading = false;
        this.render();
      }
    }
  }

  private async loadCandidatesForSlot(
    slot: NimiDeclaredAiSlot,
    capturedScope: NimiAppScope | null = this.scope,
    capturedEpoch: number = this._slotCacheEpoch,
    update?: 'search' | { refresh: string },
  ): Promise<void> {
    const client = capturedScope?.client;
    if (!client?.aiConfig) return;
    const copy = getShellCopy(this._locale);
    const allowedRoutes = resolveSlotAllowedRoutes(slot);
    const cached = update ? this._slotCandidates.get(slot.slotId) : undefined;
    const refreshRef = typeof update === 'object' ? update.refresh : undefined;
    const cachedOptions = cached?.options ?? [];
    const options = cachedOptions.filter((candidate) => candidate.source !== 'cloud');
    const request = Symbol();
    this._candidateLoads.set(slot.slotId, request);
    const search = this._drawerSearch.trim();
    const truncated = new Set(refreshRef ? cached?.truncated : []);
    let connectors: readonly NimiAIConfigCloudConnectorOption[] = cached?.connectors ?? [];
    let cloudError = false;

    // 1. Current machine local choice (NEVER mutates Machine Loadout!)
    if (!cached && allowedRoutes.has('local')) {
      const localRes = await client.aiConfig
        .listOptions({ kind: 'local-loadouts', capabilityContract: slot.capabilityContract })
        .catch(() => null);
      const localLoadouts = localRes?.kind === 'local-loadouts' ? localRes.options : [];
      options.push({
        id: `local:${slot.capabilityContract}`,
        localLoadouts,
        title: copy.currentMachineLocalOption,
        subtitle: copy.currentMachineLocalHint,
        source: 'local',
        capabilityContract: slot.capabilityContract,
        applyIntent: (targetSlot, existingDefaults) => ({
          ...createNimiLocalAIConfigCapabilityIntent({
            capabilityContract: targetSlot.capabilityContract,
            requiredFeatures: [...(targetSlot.requiredFeatures ?? [])],
          }),
          ...(existingDefaults && Object.keys(existingDefaults).length > 0
            ? {
                defaults: nimiRuntimeJsonToProtoStruct(existingDefaults),
              }
            : {}),
        }),
      });
    }

    // 2. Local Service (External Executors)
    if (!cached && allowedRoutes.has('external')) {
      const extExecRes = await client.aiConfig
        .listOptions({ kind: 'external-executors', capabilityContract: slot.capabilityContract })
        .catch(() => null);
      if (extExecRes && extExecRes.kind === 'external-executors') {
        for (const exec of extExecRes.options) {
          const extTargets = await client.aiConfig
            .listOptions({
              kind: 'external-targets',
              capabilityContract: slot.capabilityContract,
              executorRef: exec.executorRef,
            })
            .catch(() => null);
          if (extTargets && extTargets.kind === 'external-targets') {
            for (const target of extTargets.options as readonly NimiAIConfigExternalTargetOption[]) {
              options.push({
                id: externalCandidateId(target),
                title: target.displayName || target.modelName || target.targetRef,
                subtitle: exec.displayName,
                source: 'local-service',
                verificationState:
                  target.verificationState === 'verified' || target.verificationState === 'unverified'
                    ? target.verificationState
                    : undefined,
                capabilityContract: slot.capabilityContract,
                applyIntent: (targetSlot, existingDefaults) => ({
                  ...createNimiExternalAIConfigCapabilityIntent({
                    capabilityContract: targetSlot.capabilityContract,
                    executorRef: exec.executorRef,
                    targetRef: target.targetRef,
                    requiredFeatures: [...(targetSlot.requiredFeatures ?? [])],
                  }),
                  ...(existingDefaults && Object.keys(existingDefaults).length > 0
                    ? {
                        defaults: nimiRuntimeJsonToProtoStruct(existingDefaults),
                      }
                    : {}),
                }),
              });
            }
          }
        }
      }
    }

    // Search uses the existing Connector choices. Live refresh replaces only
    // the requested connection and commits no partial list on failure.
    if (allowedRoutes.has('cloud')) {
      if (!cached) {
        const result = await client.aiConfig
          .listOptions({ kind: 'cloud-connectors', capabilityContract: slot.capabilityContract })
          .catch(() => null);
        if (result?.kind === 'cloud-connectors') connectors = result.options;
        else cloudError = true;
      }
      for (const connection of connectors) {
        if (this.scope !== capturedScope || this._candidateLoads.get(slot.slotId) !== request) return;
        const { connectorRef } = connection;
        if (refreshRef && connectorRef !== refreshRef) {
          options.push(...cachedOptions.filter((item) => item.cloudTarget?.connectorRef === connectorRef));
          continue;
        }
        try {
          const result = await client.aiConfig.listOptions({
            kind: 'cloud-targets', capabilityContract: slot.capabilityContract, connectorRef,
            ...(search ? { search } : {}),
            ...(refreshRef ? { refreshLive: true } : {}),
          });
          if (result.kind !== 'cloud-targets') throw new Error('Cloud target options mismatch');
          if (result.truncated) truncated.add(connectorRef);
          else truncated.delete(connectorRef);
          for (const target of result.options) {
            options.push({
              id: cloudCandidateId(target),
              cloudTarget: target,
              title: target.label || target.target.modelId,
              subtitle: target.target.targetSource === 'discovered' && target.label && target.label !== target.target.modelId
                ? `${connection.label || connection.provider} · ${target.target.modelId}`
                : connection.label || connection.provider,
              source: 'cloud',
              verificationState: target.verificationState,
              capabilityContract: slot.capabilityContract,
              applyIntent: cloudIntent(connectorRef, target.target),
            });
          }
        } catch (error) {
          if (refreshRef) throw error;
          cloudError = true;
        }
      }
    }

    if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
    if (!cached && slot.capabilityContract === 'audio.synthesize') {
      const voicesRes = await client.aiConfig
        .listOptions({ kind: 'preset-voices', slotId: slot.slotId })
        .catch(() => null);
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      if (voicesRes && voicesRes.kind === 'preset-voices') {
        this._slotPresetVoices.set(slot.slotId, voicesRes.options);
      }
    }

    if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
    if (this._candidateLoads.get(slot.slotId) !== request) return;
    this._slotCandidates.set(slot.slotId, { options, connectors, truncated, search, cloudError });
  }

  private render(): void {
    const copy = getShellCopy(this._locale);
    const blocked = this.isLightDomBlocked();
    this.applySiblingLightDomInert(blocked);

    const showSignedInDock = !blocked && !this.hasExternalStatusPill && this._snapshot.identity.status === 'signed-in';
    if (!showSignedInDock) this.removeSignedInDock();
    const dock = this.container.querySelector<HTMLElement>('.floating-dock:has(.dock-icon-btn)');
    const showDrawer = this._drawerOpen && this.getDeclaredSlots().length > 0;
    const drawer = showDrawer ? this.container.querySelector<HTMLElement>('.drawer-backdrop') : null;
    for (const child of Array.from(this.container.children)) {
      if (child !== dock && child !== drawer) child.remove();
    }

    const appName = this._bootstrap.displayName || copy.defaultAppName;
    const pcName =
      this._tunnelStatus?.pcDisplayName
      || this._snapshot.runtime.displayName
      || copy.defaultPcName;

    // 1. Always-on draft retention top recovery bar (when Light DOM stays interactive!)
    if (!blocked && this._snapshot.identity.status === 'signed-in') {
      if (this._snapshot.runtime.status === 'recovering') {
        this.container.appendChild(this.renderRecoveryBar(copy.reconnectingBanner(pcName), true));
      } else if (this._snapshot.runtime.status === 'disconnected' && this._snapshot.webView !== null) {
        this.container.appendChild(this.renderRecoveryBar(copy.disconnectedDraftBanner(pcName), true));
      }
    }

    // 2. Blocking gate card OR guest-preview floating pill OR floating corner dock
    if (blocked) {
      this.container.appendChild(this.renderGateCard(appName, pcName));
    } else if (!this.hasExternalStatusPill) {
      const current = dock ?? this.renderFloatingDock();
      if (!dock) this.container.appendChild(current);
      if (showSignedInDock) this.updateFloatingDock(current, pcName);
      this.updateDockLayoutSheet();
    }

    // 3. Model Drawer overlay (when open)
    if (showDrawer) {
      const current = this.renderModelDrawer(drawer);
      if (current !== drawer) {
        drawer?.remove();
        this.container.appendChild(current);
        (current.querySelector<HTMLElement>('.search-input') ?? current.querySelector<HTMLElement>('button'))?.focus();
      }
    }
  }

  private renderRecoveryBar(message: string, showRetry: boolean): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const bar = createEl(doc, 'div', 'recovery-bar');
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    bar.setAttribute('data-shell-part', 'recovery-bar');

    const dot = createEl(doc, 'span', 'recovery-bar-dot');
    dot.setAttribute('aria-hidden', 'true');
    bar.appendChild(dot);

    const text = createEl(doc, 'span', undefined, message);
    bar.appendChild(text);

    if (showRetry) {
      const retryBtn = createEl(doc, 'button', 'btn btn-secondary btn-sm', copy.retryNow);
      retryBtn.type = 'button';
      retryBtn.disabled = this._snapshot.busy !== 'none';
      retryBtn.addEventListener('click', () => this.triggerConnect());
      bar.appendChild(retryBtn);
    }

    return bar;
  }

  private renderGateCard(appName: string, pcName: string): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const { identity, runtime, busy, issue, pendingRevocation } = this._snapshot;
    const isGuestModal =
      this.getAccessMode() === 'guest-preview'
      && identity.status !== 'signed-in'
      && !pendingRevocation
      && !REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '');

    const backdrop = createEl(doc, 'div', isGuestModal ? 'backdrop backdrop-modal' : 'backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('data-shell-part', 'gate-backdrop');

    const card = createEl(doc, 'section', 'card');
    card.setAttribute('data-shell-part', 'gate-card');

    // Header
    const header = createEl(doc, 'div', 'card-header');
    const brandRow = createEl(doc, 'div', 'brand-row');
    if (this._bootstrap.iconUrl) {
      const img = createEl(doc, 'img', 'app-icon');
      img.src = this._bootstrap.iconUrl;
      img.alt = '';
      brandRow.appendChild(img);
    } else {
      const mark = createEl(doc, 'div', 'brand-mark');
      mark.setAttribute('aria-hidden', 'true');
      mark.appendChild(createNimiBrandSvg(doc, 'brand-mark-svg', 'nimi-gate-brand-grad'));
      brandRow.appendChild(mark);
    }

    const titleBlock = createEl(doc, 'div', 'title-block');
    titleBlock.appendChild(createEl(doc, 'span', 'eyebrow', copy.brandLabel));
    const heading = createEl(doc, 'h1', 'title');
    titleBlock.appendChild(heading);
    brandRow.appendChild(titleBlock);
    header.appendChild(brandRow);

    if (isGuestModal) {
      const closeBtn = createEl(doc, 'button', 'btn btn-ghost btn-sm', copy.close);
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        this.closeGuestModal();
      });
      header.appendChild(closeBtn);
    }
    card.appendChild(header);

    const subtitle = createEl(doc, 'p', 'subtitle');
    card.appendChild(subtitle);

    const actions = createEl(doc, 'div', 'actions');

    // Determine exact consumer state
    if (pendingRevocation) {
      heading.textContent = copy.sessionRevokedTitle;
      subtitle.textContent = copy.sessionRevokedSubtitle;
      const retryBtn = createEl(doc, 'button', 'btn btn-primary', copy.retryEndSession);
      retryBtn.type = 'button';
      retryBtn.disabled = busy !== 'none';
      retryBtn.addEventListener('click', () => this.triggerSignOut());
      actions.appendChild(retryBtn);
    } else if (
      this._tunnelStatus
      && (this._tunnelStatus.state === 'app-not-running'
        || this._tunnelStatus.state === 'waking'
        || this._tunnelStatus.state === 'wake-failed'
        || this._tunnelStatus.state === 'unavailable')
    ) {
      if (this._tunnelStatus.state === 'unavailable') {
        heading.textContent = copy.tunnelUnavailableTitle(appName);
        subtitle.textContent = copy.tunnelUnavailableSubtitle(appName, pcName);
      } else {
        // PC app not running / waking / wake-failed state
        heading.textContent = copy.pcAppStoppedTitle(appName);
        if (this._tunnelStatus.desktopHomeAvailable === false) {
          subtitle.textContent = copy.pcAppStoppedHomeUnavailable(appName, pcName);
        } else if (this._tunnelStatus.wakeEnabled === false) {
          subtitle.textContent = copy.pcAppStoppedWakeDisabled(appName, pcName);
        } else {
          subtitle.textContent =
            this._tunnelStatus.state === 'wake-failed'
              ? copy.pcAppWakeFailed(appName, pcName)
              : copy.pcAppStoppedWakeEnabled(appName, pcName);
          const startBtn = createEl(
            doc,
            'button',
            'btn btn-primary',
            this._wakingApp ? copy.wakingAppOnPc(appName) : copy.startAppOnPcCta(appName),
          );
          startBtn.type = 'button';
          startBtn.disabled = this._wakingApp;
          startBtn.addEventListener('click', () => {
            if (!this._tunnelTransport?.requestWake || this._wakingApp) return;
            const previousStatus = this._tunnelStatus;
            this._wakingApp = true;
            if (previousStatus) {
              this._tunnelStatus = { ...previousStatus, state: 'waking' };
            }
            this.render();
            void this._tunnelTransport
              .requestWake()
              .then((nextStatus) => {
                const merged: NimiShellTunnelStatus = {
                  ...nextStatus,
                  ...(nextStatus.pcDisplayName || previousStatus?.pcDisplayName
                    ? { pcDisplayName: nextStatus.pcDisplayName ?? previousStatus?.pcDisplayName }
                    : {}),
                };
                this.setTunnelStatus(merged);
              })
              .catch(() => {
                this._wakingApp = false;
                this.setTunnelStatus({
                  ...(previousStatus ?? { state: 'wake-failed' }),
                  state: 'wake-failed',
                  reasonCode: 'WAKE_REQUEST_FAILED',
                });
              });
          });
          actions.appendChild(startBtn);
        }
      }
      const checkBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.checkAgain);
      checkBtn.type = 'button';
      checkBtn.addEventListener('click', () => this.triggerCheckAgain());
      actions.appendChild(checkBtn);
    } else if (REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '')) {
      const reason = issue?.reasonCode;
      if (reason === 'RUNTIME_CLIENT_SOURCE_PAUSED') {
        heading.textContent = copy.accessPausedTitle;
        subtitle.textContent = copy.accessPausedSubtitle;
        const checkBtn = createEl(doc, 'button', 'btn btn-primary', copy.checkAgain);
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => this.triggerCheckAgain());
        actions.appendChild(checkBtn);
      } else if (reason === 'RUNTIME_CLIENT_NOT_ADMITTED' || reason === 'SOURCE_NOT_ALLOWED') {
        heading.textContent = copy.accessDeniedTitle;
        subtitle.textContent = copy.accessDeniedSubtitle;
        const checkBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.checkAgain);
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => this.triggerCheckAgain());
        actions.appendChild(checkBtn);
      } else {
        heading.textContent = copy.sessionRevokedTitle;
        subtitle.textContent = copy.sessionRevokedSubtitle;
        if (identity.status === 'signed-out' && this._session?.account.kind === 'app-session') {
          const signInBtn = createEl(doc, 'button', 'btn btn-primary', copy.signInCta);
          signInBtn.type = 'button';
          signInBtn.disabled = busy !== 'none';
          signInBtn.addEventListener('click', () => this.triggerSignIn());
          actions.appendChild(signInBtn);
        } else {
          const checkBtn = createEl(doc, 'button', 'btn btn-primary', copy.checkAgain);
          checkBtn.type = 'button';
          checkBtn.addEventListener('click', () => this.triggerCheckAgain());
          actions.appendChild(checkBtn);
        }
      }
      if (identity.status === 'signed-in' && this._session?.account.kind === 'app-session') {
        const signOutBtn = createEl(doc, 'button', 'btn btn-ghost btn-full', copy.signOut);
        signOutBtn.type = 'button';
        signOutBtn.disabled = busy !== 'none';
        signOutBtn.addEventListener('click', () => this.triggerSignOut());
        actions.appendChild(signOutBtn);
      }
    } else if (identity.status === 'checking') {
      heading.textContent = appName;
      subtitle.textContent = copy.checkingAccount;
    } else if (identity.status === 'unavailable') {
      heading.textContent = copy.accountUnavailableTitle;
      subtitle.textContent = copy.accountUnavailableSubtitle;
      const checkBtn = createEl(doc, 'button', 'btn btn-primary', copy.checkAgain);
      checkBtn.type = 'button';
      checkBtn.addEventListener('click', () => this.triggerCheckAgain());
      actions.appendChild(checkBtn);
      if (this._session?.account.kind === 'home-managed') {
        const homeBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.manageAccountInHome);
        homeBtn.type = 'button';
        homeBtn.addEventListener('click', () => this.triggerOpenAccountOwner());
        actions.appendChild(homeBtn);
      }
    } else if (identity.status === 'signed-out') {
      // State 1: Signed-out branded card with 3-step onboarding strip
      heading.textContent = appName;
      subtitle.textContent = this._bootstrap.description || copy.signedOutSubtitle(appName);

      const steps = createEl(doc, 'ol', 'steps-strip');
      for (const stepText of [copy.onboardingStep1, copy.onboardingStep2, copy.onboardingStep3(appName)]) {
        const li = createEl(doc, 'li');
        const dot = createEl(doc, 'span', 'step-dot');
        dot.setAttribute('aria-hidden', 'true');
        li.appendChild(dot);
        li.appendChild(createEl(doc, 'span', undefined, stepText));
        steps.appendChild(li);
      }
      card.appendChild(steps);

      if (this._session?.account.kind === 'home-managed') {
        const homeBtn = createEl(doc, 'button', 'btn btn-primary', copy.manageAccountInHome);
        homeBtn.type = 'button';
        homeBtn.addEventListener('click', () => this.triggerOpenAccountOwner());
        actions.appendChild(homeBtn);
      } else {
        const signInBtn = createEl(
          doc,
          'button',
          'btn btn-primary',
          busy === 'sign-in' ? copy.signingIn : copy.signInCta,
        );
        signInBtn.type = 'button';
        signInBtn.disabled = busy !== 'none';
        signInBtn.addEventListener('click', () => this.triggerSignIn());
        actions.appendChild(signInBtn);

        if (busy === 'sign-in') {
          const cancelBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.cancelSignIn);
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', () => this._session?.cancelSignIn());
          actions.appendChild(cancelBtn);
        }
      }
    } else {
      // Signed-in but not connected -> State 2: Pre-connection / Action-required
      const reason = issue?.reasonCode;
      if (reason === 'PRIMARY_RUNTIME_NOT_BOUND') {
        heading.textContent = copy.unboundTitle;
        subtitle.textContent = copy.unboundSubtitle;
        const steps = createEl(doc, 'ol', 'steps-strip');
        for (const stepText of [copy.unboundStep1, copy.unboundStep2, copy.unboundStep3]) {
          const li = createEl(doc, 'li');
          const dot = createEl(doc, 'span', 'step-dot');
          dot.setAttribute('aria-hidden', 'true');
          li.appendChild(dot);
          li.appendChild(createEl(doc, 'span', undefined, stepText));
          steps.appendChild(li);
        }
        card.appendChild(steps);

        const setupUrl = this.getOfficialUrl('/account/runtime');
        if (setupUrl) {
          const setupLink = createEl(doc, 'a', 'btn btn-primary', copy.openPcSetup);
          setupLink.href = setupUrl;
          setupLink.target = '_blank';
          setupLink.rel = 'noreferrer';
          actions.appendChild(setupLink);
        }

        const checkBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.checkAgain);
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => this.triggerCheckAgain());
        actions.appendChild(checkBtn);
      } else if (runtime.status === 'connecting' && runtime.stage === 'awaiting-pc-approval') {
        heading.textContent = copy.awaitingApprovalTitle(pcName);
        subtitle.textContent = copy.awaitingApprovalSubtitle(pcName, appName);
        const cancelBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.cancel);
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => this.triggerDisconnect());
        actions.appendChild(cancelBtn);
      } else if (runtime.status === 'connecting' && runtime.stage === 'waiting-for-pc') {
        heading.textContent = copy.waitingForPcTitle(pcName);
        subtitle.textContent = copy.waitingForPcSubtitle(pcName, appName);
        const cancelBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.cancel);
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => this.triggerDisconnect());
        actions.appendChild(cancelBtn);
      } else if (
        reason === 'PRIMARY_RUNTIME_OFFLINE'
        || reason === 'PRIMARY_RUNTIME_ACTIVATION_PENDING'
      ) {
        heading.textContent = copy.pcOfflineTitle(pcName);
        subtitle.textContent = copy.pcOfflineSubtitle(pcName);
        const checkBtn = createEl(doc, 'button', 'btn btn-primary', copy.checkAgain);
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => this.triggerCheckAgain());
        actions.appendChild(checkBtn);
      } else if (reason === 'RUNTIME_COORDINATION_UNAVAILABLE') {
        heading.textContent = copy.pcCheckingTitle;
        subtitle.textContent = copy.pcCheckingSubtitle;
        const checkBtn = createEl(doc, 'button', 'btn btn-primary', copy.checkAgain);
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => this.triggerCheckAgain());
        actions.appendChild(checkBtn);
      } else if (runtime.status === 'connecting') {
        heading.textContent = copy.connectingPc;
        subtitle.textContent = pcName;
        const cancelBtn = createEl(doc, 'button', 'btn btn-secondary btn-full', copy.cancel);
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => this.triggerDisconnect());
        actions.appendChild(cancelBtn);
      } else {
        heading.textContent = appName;
        subtitle.textContent = copy.pcOfflineSubtitle(pcName);
        const connectBtn = createEl(doc, 'button', 'btn btn-primary', copy.connectPcCta);
        connectBtn.type = 'button';
        connectBtn.disabled = busy !== 'none';
        connectBtn.addEventListener('click', () => this.triggerConnect());
        actions.appendChild(connectBtn);
      }

      if (this._session?.account.kind === 'app-session') {
        const signOutBtn = createEl(doc, 'button', 'btn btn-ghost btn-full', copy.signOut);
        signOutBtn.type = 'button';
        signOutBtn.disabled = busy !== 'none';
        signOutBtn.addEventListener('click', () => this.triggerSignOut());
        actions.appendChild(signOutBtn);
      }
    }

    card.appendChild(actions);

    // Useful links & destination notice on signed-out state
    if (identity.status === 'signed-out') {
      card.appendChild(createEl(doc, 'p', 'footnote', copy.destinationNotice));
      const linksRow = createEl(doc, 'div', 'links-row');
      const introUrl = this._bootstrap.introductionUrl
        ? safeExternalUrl(this._bootstrap.officialWebBaseUrl, this._bootstrap.introductionUrl)
        : undefined;
      const homeUrl = this.getOfficialUrl('/');
      if (introUrl) {
        const a = createEl(doc, 'a', 'link', `${copy.aboutApp} ↗`);
        a.href = introUrl;
        a.target = '_blank';
        a.rel = 'noreferrer';
        linksRow.appendChild(a);
      }
      if (homeUrl) {
        const a = createEl(doc, 'a', 'link', `${copy.learnNimi} ↗`);
        a.href = homeUrl;
        a.target = '_blank';
        a.rel = 'noreferrer';
        linksRow.appendChild(a);
      }
      if (linksRow.childNodes.length > 0) card.appendChild(linksRow);
    }

    // Collapsible Technical Details (ONLY place raw reasonCode/diagnostic/message appear!)
    if (issue || this._tunnelStatus?.reasonCode) {
      card.appendChild(this.renderTechnicalDetails());
    }

    backdrop.appendChild(card);
    return backdrop;
  }

  private renderTechnicalDetails(): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const details = createEl(doc, 'details', 'details-box');
    details.setAttribute('data-shell-part', 'technical-details');
    details.appendChild(createEl(doc, 'summary', undefined, copy.technicalDetails));

    const body = createEl(doc, 'div', 'details-body');
    const payload = {
      ...(this._snapshot.issue
        ? {
            area: this._snapshot.issue.area,
            reasonCode: this._snapshot.issue.reasonCode,
            ...(this._snapshot.issue.actionHint ? { actionHint: this._snapshot.issue.actionHint } : {}),
            message: this._snapshot.issue.message,
            ...(this._snapshot.issue.diagnostic ? { diagnostic: this._snapshot.issue.diagnostic } : {}),
          }
        : {}),
      ...(this._tunnelStatus?.reasonCode
        ? {
            tunnelState: this._tunnelStatus.state,
            tunnelReasonCode: this._tunnelStatus.reasonCode,
            ...(this._tunnelStatus.message ? { tunnelMessage: this._tunnelStatus.message } : {}),
          }
        : {}),
    };
    const serialized = JSON.stringify(payload, null, 2);
    body.appendChild(createEl(doc, 'pre', 'diag-pre', serialized));

    const copyBtn = createEl(
      doc,
      'button',
      'btn btn-secondary btn-sm',
      this._diagnosticsCopied ? copy.copiedDiagnostics : copy.copyDiagnostics,
    );
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      void this.copyDiagnostics(serialized);
    });
    body.appendChild(copyBtn);
    details.appendChild(body);
    return details;
  }

  private removeSignedInDock(): void {
    const dock = this.container.querySelector('.floating-dock:has(.dock-icon-btn)');
    if (!dock) return;
    dock.remove();
    this._dockDragging = false;
    this._dockDragX = null;
    this._dockDragY = null;
    this._dockSnapTargetLeftPx = null;
    this._detachDockDragListeners?.();
    this._detachDockDragListeners = null;
    if (this._dockSnapTimer !== null) {
      clearTimeout(this._dockSnapTimer);
      this._dockSnapTimer = null;
    }
  }

  private renderFloatingDock(): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const dock = createEl(doc, 'div', 'floating-dock');
    dock.setAttribute('data-shell-part', 'floating-dock');
    dock.setAttribute('data-side', this._dockSide);

    if (this._snapshot.identity.status !== 'signed-in') {
      // guest-preview non-blocking sign-in pill
      const pill = createEl(doc, 'button', 'dock-pill dock-pill-primary');
      pill.type = 'button';
      pill.appendChild(createNimiBrandSvg(doc, 'dock-pill-svg', 'nimi-dock-guest-grad'));
      pill.appendChild(createEl(doc, 'span', undefined, copy.guestPreviewPill));
      pill.addEventListener('click', () => {
        this.openGuestModal();
      });
      dock.appendChild(pill);
      return dock;
    }

    const trigger = createEl(doc, 'button', 'dock-icon-btn');
    trigger.type = 'button';
    trigger.setAttribute('data-shell-part', 'dock-trigger');
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.appendChild(createNimiBrandSvg(doc, 'dock-nimi-svg', 'nimi-dock-icon-grad'));
    let pointerStartX = 0;
    let pointerStartY = 0;
    let originX = 0;
    let originY = 0;
    let didDrag = false;
    let activePointerId: number | null = null;
    let suppressNextClick = false;
    const win = doc.defaultView;

    const handlePointerMove = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      const dx = event.clientX - pointerStartX;
      const dy = event.clientY - pointerStartY;
      if (!didDrag && Math.hypot(dx, dy) < DOCK_DRAG_THRESHOLD_PX) return;
      didDrag = true;
      if (!this._dockDragging) {
        this._dockDragging = true;
        this._dockSnapTargetLeftPx = null;
        if (this._dockSnapTimer !== null) {
          clearTimeout(this._dockSnapTimer);
          this._dockSnapTimer = null;
        }
        dock.setAttribute('data-dragging', 'true');
        dock.removeAttribute('data-snapping');
        if (this._dockPopoverOpen) {
          this._dockPopoverOpen = false;
          this._hubActiveSlotId = null;
          dock.querySelector('.dock-hub')?.remove();
          trigger.setAttribute('aria-expanded', 'false');
        }
      }
      this._dockDragX = originX + dx;
      this._dockDragY = originY + dy;
      this.updateDockLayoutSheet();
    };

    const detachWindowDragListeners = () => {
      if (!win) return;
      win.removeEventListener('pointermove', handlePointerMove);
      win.removeEventListener('pointerup', finishDrag);
      win.removeEventListener('pointercancel', finishDrag);
      if (this._detachDockDragListeners === detachWindowDragListeners) {
        this._detachDockDragListeners = null;
      }
    };

    const finishDrag = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      activePointerId = null;
      detachWindowDragListeners();
      if (!didDrag) return;
      suppressNextClick = event.type === 'pointerup';
      const { width, height } = this.getViewportMetrics();
      const finalX = this._dockDragX ?? originX;
      const finalY = this._dockDragY ?? originY;
      this._dockSide = finalX + DOCK_SIZE_PX / 2 < width / 2 ? 'left' : 'right';
      const clampedTop = Math.max(DOCK_SAFE_TOP_PX, Math.min(height - DOCK_SAFE_BOTTOM_PX - DOCK_SIZE_PX, finalY));
      this._dockYRatio = height > 0 ? clampedTop / height : DOCK_DEFAULT_Y_RATIO;
      this._dockDragging = false;
      this._dockDragX = null;
      this._dockDragY = null;
      this._dockSnapTargetLeftPx =
        this._dockSide === 'left' ? DOCK_EDGE_MARGIN_PX : Math.max(0, width - DOCK_EXPANDED_WIDTH_PX);
      this.savePersistedDockPosition();
      dock.removeAttribute('data-dragging');
      dock.setAttribute('data-side', this._dockSide);
      dock.setAttribute('data-snapping', 'true');
      this.updateDockLayoutSheet();
      if (this._dockSnapTimer !== null) clearTimeout(this._dockSnapTimer);
      this._dockSnapTimer = setTimeout(() => {
        this._dockSnapTimer = null;
        this._dockSnapTargetLeftPx = null;
        this.container.querySelector('.floating-dock')?.removeAttribute('data-snapping');
        this.updateDockLayoutSheet();
      }, 250);
    };

    trigger.addEventListener('pointerdown', (event) => {
      if (activePointerId !== null || event.button !== 0) return;
      suppressNextClick = false;
      const { width, height } = this.getViewportMetrics();
      const rect = trigger.getBoundingClientRect();
      pointerStartX = event.clientX;
      pointerStartY = event.clientY;
      originX =
        rect.width > 0
          ? rect.left
          : this._dockSide === 'left'
            ? DOCK_EDGE_MARGIN_PX
            : width - DOCK_EXPANDED_WIDTH_PX;
      originY = rect.height > 0 ? rect.top : this.computeClampedDockTop(height);
      didDrag = false;
      activePointerId = event.pointerId;
      if (win) {
        this._detachDockDragListeners?.();
        this._detachDockDragListeners = detachWindowDragListeners;
        win.addEventListener('pointermove', handlePointerMove);
        win.addEventListener('pointerup', finishDrag);
        win.addEventListener('pointercancel', finishDrag);
      }
      if (typeof trigger.setPointerCapture === 'function' && event.pointerId !== undefined) {
        try {
          trigger.setPointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic PointerEvents without active pointerId.
        }
      }
    });

    trigger.addEventListener('pointerup', finishDrag);
    trigger.addEventListener('pointercancel', finishDrag);
    trigger.addEventListener('lostpointercapture', finishDrag);

    trigger.addEventListener('click', (event) => {
      if (suppressNextClick && event.detail !== 0) {
        suppressNextClick = false;
        return;
      }
      this._dockPopoverOpen = !this._dockPopoverOpen;
      if (!this._dockPopoverOpen) {
        this._hubActiveSlotId = null;
        this._drawerSearch = '';
        this._drawerError = null;
        this._drawerNotice = null;
      }
      this.render();
      if (this._dockPopoverOpen) {
        dock.querySelector<HTMLElement>('.dock-hub button, .dock-hub a[href]')?.focus();
        if (this._snapshot.runtime.status === 'connected' && this.getDeclaredSlots().length > 0) {
          void this.refreshSlotsInternal();
        }
      }
    });

    dock.appendChild(trigger);
    return dock;
  }

  private updateFloatingDock(dock: HTMLElement, pcName: string): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const trigger = dock.querySelector<HTMLButtonElement>('.dock-icon-btn')!;
    const status = this._snapshot.runtime.status;
    const statusLabel =
      status === 'connected'
        ? `${copy.statusConnected} · ${pcName}`
        : status === 'connecting'
          ? copy.statusConnecting
          : status === 'recovering'
            ? copy.statusReconnecting
            : copy.statusDisconnected;

    const declaredSlots = this.getDeclaredSlots();
    const unsetSlotCount =
      status === 'connected'
        ? declaredSlots.filter((slot) => (this._slotStates.get(slot.slotId)?.source ?? 'unset') === 'unset').length
        : 0;
    const isAttentionNeeded =
      status === 'disconnected' || status === 'unavailable' || unsetSlotCount > 0;

    trigger.setAttribute('data-status', status);
    trigger.setAttribute('aria-expanded', String(this._dockPopoverOpen));
    if (isAttentionNeeded) {
      trigger.setAttribute('data-has-attention', 'true');
    } else {
      trigger.removeAttribute('data-has-attention');
    }
    const ariaParts = [copy.statusPillAriaLabel(statusLabel)];
    if (unsetSlotCount > 0) {
      ariaParts.push(copy.unsetSlotsBadgeLabel(unsetSlotCount));
    }
    trigger.setAttribute('aria-label', ariaParts.join(' · '));
    trigger.title = copy.dockTitle(statusLabel);
    if (!this._dockPopoverOpen && !isAttentionNeeded && status === 'connected') {
      trigger.setAttribute('data-idle-tuck', 'true');
    } else {
      trigger.removeAttribute('data-idle-tuck');
    }

    trigger.querySelector('.dock-corner-badge')?.remove();
    if (status === 'disconnected' || status === 'unavailable') {
      const alertBadge = createEl(doc, 'span', 'dock-corner-badge', '!');
      alertBadge.setAttribute('data-tone', 'danger');
      alertBadge.setAttribute('aria-hidden', 'true');
      trigger.appendChild(alertBadge);
    } else if (unsetSlotCount > 0) {
      const countBadge = createEl(doc, 'span', 'dock-corner-badge', String(unsetSlotCount));
      countBadge.setAttribute('data-tone', 'warning');
      countBadge.setAttribute('aria-hidden', 'true');
      trigger.appendChild(countBadge);
    }

    const panel = dock.querySelector<HTMLElement>('.dock-hub');
    if (this._dockPopoverOpen) {
      this.renderAccountPopover(pcName, panel ?? dock.appendChild(createEl(doc, 'div', 'dock-hub')));
    } else {
      panel?.remove();
    }
  }

  private renderAccountPopover(pcName: string, panel: HTMLElement): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const focused = this.root.activeElement as HTMLElement | null;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('data-shell-part', 'control-hub');
    panel.setAttribute('data-side', this._dockSide);
    panel.setAttribute('aria-label', copy.statusPillAriaLabel(pcName));

    // 1. Nimi Kit Hub Header: brand mark + account displayName + Nimi Home entry
    const header = createEl(doc, 'div', 'hub-header');
    const identityBox = createEl(doc, 'div', 'hub-identity');
    identityBox.appendChild(createNimiBrandSvg(doc, 'hub-brand-svg', 'nimi-hub-brand-grad'));
    const userDisplay =
      this._snapshot.identity.status === 'signed-in'
        ? this._snapshot.identity.user?.displayName || copy.signedInLabel
        : copy.signedInLabel;
    identityBox.appendChild(createEl(doc, 'span', 'hub-user-name', userDisplay));
    header.appendChild(identityBox);

    if (this._session?.account.kind === 'home-managed') {
      const manageBtn = createEl(doc, 'button', 'btn btn-ghost btn-xs', copy.manageAccountInHome);
      manageBtn.type = 'button';
      manageBtn.addEventListener('click', () => this.triggerOpenAccountOwner());
      header.appendChild(manageBtn);
    } else {
      const homeUrl = this.getOfficialUrl('/account');
      if (homeUrl) {
        const homeLink = createEl(doc, 'a', 'link', `${copy.openNimiHome} ↗`);
        homeLink.href = homeUrl;
        homeLink.target = '_blank';
        homeLink.rel = 'noreferrer';
        header.appendChild(homeLink);
      }
    }
    const oldHeader = panel.querySelector('.hub-header');
    if (!oldHeader) panel.prepend(header);
    else if (!oldHeader.isEqualNode(header)) oldHeader.replaceWith(header);

    const oldBody = panel.querySelector<HTMLElement>('.hub-body');
    const body = createEl(doc, 'div', 'hub-body');
    const declaredSlots = this.getDeclaredSlots();
    const activeHubSlot = this._hubActiveSlotId
      ? declaredSlots.find((s) => s.slotId === this._hubActiveSlotId) ?? null
      : null;

    if (activeHubSlot) {
      // Inline Slot Model Picker inside the Hub (zero full-screen drawer needed!)
      if (oldBody?.dataset.slotId === activeHubSlot.slotId && oldBody.lang === this._locale) {
        this.updateSlotPicker(oldBody, activeHubSlot);
        return;
      }
      body.dataset.slotId = activeHubSlot.slotId;
      body.lang = this._locale;
      this.populateHubSlotPicker(body, activeHubSlot);
    } else {
      // Main Hub Overview: My Nimi PC status card + inline AI Slots list
      const pcCard = createEl(doc, 'div', 'hub-pc-card');
      const status = this._snapshot.runtime.status;
      const statusLabel =
        status === 'connected'
          ? `${copy.statusConnected} · ${pcName}`
          : status === 'recovering'
            ? copy.statusReconnecting
            : status === 'connecting'
              ? copy.statusConnecting
              : copy.statusDisconnected;

      const pcTop = createEl(doc, 'div', 'hub-pc-top');
      pcTop.appendChild(createEl(doc, 'span', 'popover-heading', copy.myPcStatusHeading));
      const deviceUrl = this.getOfficialUrl('/account/runtime');
      if (deviceUrl && this._session?.account.kind === 'app-session') {
        const deviceLink = createEl(doc, 'a', 'link', `${copy.viewDeviceStatus} ↗`);
        deviceLink.href = deviceUrl;
        deviceLink.target = '_blank';
        deviceLink.rel = 'noreferrer';
        pcTop.appendChild(deviceLink);
      }
      pcCard.appendChild(pcTop);

      const statusLine = createEl(doc, 'div', 'popover-status-line');
      const dot = createEl(doc, 'span', 'status-dot');
      dot.setAttribute('data-status', status);
      dot.setAttribute('aria-hidden', 'true');
      statusLine.appendChild(dot);
      statusLine.appendChild(createEl(doc, 'span', undefined, statusLabel));
      pcCard.appendChild(statusLine);

      if (this._session?.account.kind === 'app-session') {
        const pcActions = createEl(doc, 'div', 'hub-pc-actions');
        const active = status === 'connected' || status === 'connecting' || status === 'recovering';
        if (status === 'recovering') {
          const retryBtn = createEl(doc, 'button', 'btn btn-primary btn-xs', copy.retryNow);
          retryBtn.type = 'button';
          retryBtn.dataset.shellAction = 'retry';
          retryBtn.addEventListener('click', () => this.triggerConnect());
          pcActions.appendChild(retryBtn);
        }
        const connBtn = createEl(
          doc,
          'button',
          'btn btn-secondary btn-xs',
          active ? copy.disconnect : copy.connectPcCta,
        );
        connBtn.type = 'button';
        connBtn.dataset.shellAction = 'connection';
        connBtn.addEventListener('click', () => {
          if (active) this.triggerDisconnect();
          else this.triggerConnect();
        });
        pcActions.appendChild(connBtn);
        pcCard.appendChild(pcActions);
      }
      body.appendChild(pcCard);

      // Inline declared AI Model Slots (1-click access from the floating icon!)
      if (declaredSlots.length > 0) {
        const slotsSection = createEl(doc, 'div', 'hub-section');
        slotsSection.setAttribute('data-shell-part', 'hub-slots');
        const sectionHead = createEl(doc, 'div', 'hub-section-head');
        sectionHead.appendChild(createEl(doc, 'span', 'popover-heading', copy.aiModelsHeading));

        const hasUnset = declaredSlots.some(
          (slot) => (this._slotStates.get(slot.slotId)?.source ?? 'unset') === 'unset',
        );
        if (hasUnset && typeof this.scope?.client?.aiConfig?.seedFromAccountDefault === 'function') {
          const seedBtn = createEl(
            doc,
            'button',
            'btn btn-ghost btn-xs',
            this._drawerSeeding ? copy.applyingAccountDefaults : copy.applyDefaultsShort,
          );
          seedBtn.type = 'button';
          seedBtn.setAttribute('data-shell-action', 'seed-account-default');
          seedBtn.disabled = this._drawerSaving || this._drawerSeeding;
          seedBtn.addEventListener('click', () => {
            void this.seedSlotsFromAccountDefault();
          });
          sectionHead.appendChild(seedBtn);
        }
        slotsSection.appendChild(sectionHead);

        if (this._drawerError) {
          const alert = createEl(doc, 'div', 'status-banner', this._drawerError);
          alert.setAttribute('data-tone', 'danger');
          alert.setAttribute('role', 'alert');
          slotsSection.appendChild(alert);
        } else if (this._drawerNotice) {
          const notice = createEl(doc, 'div', 'status-banner', this._drawerNotice);
          notice.setAttribute('data-tone', 'info');
          notice.setAttribute('role', 'status');
          slotsSection.appendChild(notice);
        }

        const slotList = createEl(doc, 'div', 'hub-slot-list');
        for (const slot of declaredSlots) {
          const state = this._slotStates.get(slot.slotId);
          const slotLabel = state?.label || slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
          const isUnset = !state || state.source === 'unset' || !state.modelName;
          const modelDisplay = state?.modelName
            ? state.voiceName
              ? `${state.modelName} · ${state.voiceName}`
              : state.modelName
            : copy.noModelSelected;

          const row = createEl(doc, 'button', 'hub-slot-row');
          row.type = 'button';
          row.setAttribute('data-hub-slot-id', slot.slotId);

          const info = createEl(doc, 'div', 'hub-slot-info');
          info.appendChild(createEl(doc, 'span', 'hub-slot-label', slotLabel));
          const modelEl = createEl(doc, 'span', 'hub-slot-model', modelDisplay);
          if (isUnset) modelEl.setAttribute('data-unset', 'true');
          info.appendChild(modelEl);
          row.appendChild(info);

          const trailing = createEl(doc, 'span', 'hub-slot-trailing');
          const sourceKey = state?.source ?? 'unset';
          const srcBadge = createEl(doc, 'span', 'badge', copy.sourceLabels[sourceKey]);
          srcBadge.setAttribute('data-source', sourceKey);
          trailing.appendChild(srcBadge);
          const chev = createEl(doc, 'span', 'hub-chevron', '›');
          chev.setAttribute('aria-hidden', 'true');
          trailing.appendChild(chev);
          row.appendChild(trailing);

          row.addEventListener('click', () => {
            this._hubActiveSlotId = slot.slotId;
            this._drawerSearch = '';
            this._drawerError = null;
            this._drawerNotice = null;
            void this.loadDrawerData(slot.slotId);
            this.root.querySelector<HTMLInputElement>('.dock-hub .search-input')?.focus();
          });
          slotList.appendChild(row);
        }
        slotsSection.appendChild(slotList);
        body.appendChild(slotsSection);
      }

      if (this._snapshot.issue) {
        body.appendChild(this.renderTechnicalDetails());
      }
    }

    if (!oldBody) panel.appendChild(body);
    else if (!oldBody.isEqualNode(body)) oldBody.replaceWith(body);

    // Compact Kit Footer
    if (!activeHubSlot && this._session?.account.kind === 'app-session') {
      const footer = createEl(doc, 'div', 'hub-footer');
      const signOutBtn = createEl(doc, 'button', 'btn btn-ghost btn-xs', copy.signOut);
      signOutBtn.type = 'button';
      signOutBtn.addEventListener('click', () => this.triggerSignOut());
      footer.appendChild(signOutBtn);
      const oldFooter = panel.querySelector('.hub-footer');
      if (!oldFooter) panel.appendChild(footer);
      else if (!oldFooter.isEqualNode(footer)) oldFooter.replaceWith(footer);
    } else {
      panel.querySelector('.hub-footer')?.remove();
    }

    if (focused && !focused.isConnected) {
      const key = focused.dataset.hubSlotId ?? focused.dataset.shellAction ?? focused.getAttribute('href');
      const replacement = Array.from(panel.querySelectorAll<HTMLElement>('button, a[href]')).find(
        (item) => key && (item.dataset.hubSlotId ?? item.dataset.shellAction ?? item.getAttribute('href')) === key,
      );
      (replacement ?? panel.querySelector<HTMLElement>('button, a[href]'))?.focus();
    }
  }

  private returnToHubOverview(slotId: string): void {
    this._hubActiveSlotId = null;
    this._drawerSearch = '';
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-hub-slot-id]'))
      .find((row) => row.dataset.hubSlotId === slotId)?.focus();
  }

  private populateHubSlotPicker(body: HTMLElement, activeSlot: NimiDeclaredAiSlot): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const activeState = this._slotStates.get(activeSlot.slotId);
    const slotLabel =
      activeState?.label || activeSlot.label || modelConfigCapabilityFallbackLabel(activeSlot.capabilityContract);

    const subHeader = createEl(doc, 'div', 'hub-sub-header');
    const backBtn = createEl(doc, 'button', 'btn btn-ghost btn-xs', `‹ ${copy.back}`);
    backBtn.type = 'button';
    backBtn.setAttribute('data-shell-action', 'hub-back');
    backBtn.addEventListener('click', () => this.returnToHubOverview(activeSlot.slotId));
    subHeader.appendChild(backBtn);
    subHeader.appendChild(createEl(doc, 'span', 'hub-sub-title', slotLabel));
    if (isSlotLocalOnly(activeSlot)) {
      const localBadge = createEl(doc, 'span', 'badge', copy.localOnlyBadge);
      localBadge.setAttribute('data-source', 'local');
      subHeader.appendChild(localBadge);
    }
    body.appendChild(subHeader);

    this.appendSlotPicker(body, activeSlot, 'hub');
  }

  private appendSlotPicker(body: HTMLElement, slot: NimiDeclaredAiSlot, surface: 'hub' | 'drawer'): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const search = createEl(doc, 'input', 'search-input');
    search.type = 'search';
    search.placeholder = copy.searchModelsPlaceholder;
    search.setAttribute('aria-label', copy.searchModelsPlaceholder);
    search.value = this._drawerSearch;
    const candidates = createEl(doc, 'div', 'candidate-list-container');
    candidates.dataset.shellPart = `${surface}-candidate-list`;
    body.append(search, candidates);

    let composing = false;
    const applySearch = () => {
      if (this._drawerSearch === search.value) return;
      this._drawerSearch = search.value;
      this.populateDrawerCandidateList(candidates, slot);
      if (resolveSlotAllowedRoutes(slot).has('cloud')) {
        void this.loadCandidatesForSlot(slot, this.scope, this._slotCacheEpoch, 'search').then(() => {
          if (candidates.isConnected) this.updateSlotPicker(body, slot);
        });
      }
    };
    search.addEventListener('compositionstart', () => { composing = true; });
    search.addEventListener('compositionend', () => {
      composing = false;
      applySearch();
    });
    search.addEventListener('input', () => {
      if (!composing) applySearch();
    });
    this.updateSlotPicker(body, slot);
  }

  private updateReasoningControl(body: HTMLElement, slot: NimiDeclaredAiSlot, snapshot: SlotConfig | undefined): void {
    if (slot.capabilityContract !== 'text.generate') return;
    const intent = snapshot?.config?.capabilities.find((entry) => entry.capabilityContract === slot.capabilityContract);
    const effective = snapshot?.effectiveSelections?.find((entry) => entry.capabilityContract === slot.capabilityContract);
    const resource = effective?.resource;
    const profile = effective?.capabilityProfile ?? (resource?.oneofKind === 'local' ? resource.local.capabilityProfile
      : resource?.oneofKind === 'cloud' ? resource.cloud.target.capabilityProfile
        : resource?.oneofKind === 'external' ? resource.external.target.capabilityProfile : undefined);
    const selection = intent && modelConfigReasoningSelection(profile, readDefaultsFromIntent(intent));
    let section = body.querySelector<HTMLElement>('.reasoning-control');
    if (!intent || !selection) {
      section?.remove();
      return;
    }
    const copy = getShellCopy(this._locale).reasoning;
    const doc = this.ownerDocument;
    if (!section) {
      section = createEl(doc, 'div', 'reasoning-control');
      const label = createEl(doc, 'label', undefined, copy.title);
      const select = createEl(doc, 'select', 'select-input');
      select.id = `nimi-reasoning-${slot.slotId}`;
      label.htmlFor = select.id;
      const note = createEl(doc, 'span', 'option-sub');
      note.id = `${select.id}-note`;
      select.setAttribute('aria-describedby', note.id);
      section.append(label, select, note);
      body.querySelector('.search-input')!.before(section);
    }
    const select = section.querySelector('select')!;
    const note = section.querySelector('span')!;
    note.textContent = selection.incompatible ? copy.unavailable : copy.hint;
    note.setAttribute('role', selection.incompatible ? 'status' : 'note');
    const retained = selection.incompatible || !selection.options.some((item) => item.level === selection.selected);
    const choices = selection.options.map(({ level }) => {
      const option = createEl(doc, 'option', undefined, copy.levels[level]);
      option.value = level;
      return option;
    });
    if (retained) {
      const saved = createEl(doc, 'option', undefined, copy.levels[selection.selected]);
      saved.value = 'saved';
      saved.disabled = true;
      choices.unshift(saved);
    }
    if (choices.length !== select.length || choices.some((option, index) => option.value !== select.options[index]?.value)) {
      select.replaceChildren(...choices);
    }
    select.value = retained ? 'saved' : selection.selected;
    select.disabled = this._drawerSaving || this._drawerSeeding || this._drawerLoading;
    select.onchange = () => {
      const option = selection.options.find((item) => item.level === select.value);
      if (!option) return;
      void this.saveSlotChoice(slot, () => ({
        capabilityContract: intent.capabilityContract,
        requiredFeatures: intent.requiredFeatures,
        route: intent.route,
        ...(Object.keys(option.defaults).length ? { defaults: nimiRuntimeJsonToProtoStruct(option.defaults) } : {}),
      }));
    };
  }

  private updateSlotPicker(body: HTMLElement, activeSlot: NimiDeclaredAiSlot): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const candidates = body.querySelector<HTMLElement>('.candidate-list-container')!;
    const snapshot = this._slotSnapshots.get(activeSlot.slotId);
    this.updateReasoningControl(body, activeSlot, snapshot);
    const results = this._slotCandidates.get(activeSlot.slotId);
    const search = body.querySelector<HTMLInputElement>('.search-input')!;
    let actions = body.querySelector<HTMLFieldSetElement>('.cloud-actions');
    if (this._drawerLoading) actions?.remove();
    if (!actions && !this._drawerLoading && results) {
      const ready = results.connectors.filter((connector) => connector.state === 'ready');
      if (ready.length) {
        const route = snapshot?.config?.capabilities.find((entry) => entry.capabilityContract === activeSlot.capabilityContract)?.route;
        actions = createCloudModelActions(
          doc, copy, ready, route?.oneofKind === 'cloud' ? route.cloud.connectorRef : undefined,
          async (refresh) => {
            search.disabled = true;
            try {
              await this.loadCandidatesForSlot(activeSlot, this.scope, this._slotCacheEpoch, { refresh });
              if (!candidates.isConnected) return;
              this.populateDrawerCandidateList(candidates, activeSlot);
              const intent = this._slotSnapshots.get(activeSlot.slotId)?.config?.capabilities
                .find((entry) => entry.capabilityContract === activeSlot.capabilityContract);
              if (activeSlot.capabilityContract === 'text.generate'
                && intent?.route.oneofKind === 'cloud' && intent.route.cloud.connectorRef === refresh) {
                // The active model may not appear in the current search results.
                await this.refreshSlotInternal(activeSlot.slotId);
              }
            } finally {
              search.disabled = false;
            }
          },
          (connectorRef, target) => this.saveSlotChoice(activeSlot, cloudIntent(connectorRef, target), true),
        );
        search.after(actions);
      }
    }
    if (actions) actions.disabled = this._drawerSaving || this._drawerSeeding || actions.hasAttribute('aria-busy');
    const waiting = snapshot && snapshot.effectiveSelections === undefined;
    const message = this._drawerError || this._drawerNotice || (waiting ? copy.savedAwaitingStatus : results?.cloudError ? copy.cloudOptionsFailed : '');
    const banner = body.querySelector<HTMLElement>('.status-banner');
    if (message) {
      const current = banner ?? createEl(doc, 'div', 'status-banner');
      current.textContent = message;
      current.dataset.tone = this._drawerError ? 'danger' : 'info';
      current.setAttribute('role', this._drawerError ? 'alert' : 'status');
      if (!banner) candidates.before(current);
    } else {
      banner?.remove();
    }
    this.populateDrawerCandidateList(candidates, activeSlot);

    const voices = this._slotPresetVoices.get(activeSlot.slotId) ?? [];
    let section = body.querySelector<HTMLElement>('.voice-section');
    if (!voices.length || activeSlot.capabilityContract !== 'audio.synthesize') {
      section?.remove();
      return;
    }
    if (!section) {
      section = createEl(doc, 'div', 'voice-section');
      const label = createEl(doc, 'label', 'voice-label', copy.voiceSectionLabel);
      const select = createEl(doc, 'select', 'select-input');
      select.id = `nimi-voice-${activeSlot.slotId}`;
      label.htmlFor = select.id;
      select.addEventListener('change', () => { void this.selectSlotVoice(activeSlot.slotId, select.value); });
      section.append(label, select);
      body.appendChild(section);
    }
    const select = section.querySelector('select')!;
    select.disabled = this._drawerSaving || this._drawerSeeding;
    const options = [{ voiceId: '', name: copy.defaultVoiceOption }, ...voices];
    if (options.length !== select.options.length || options.some((voice, i) =>
      select.options[i]!.value !== voice.voiceId || select.options[i]!.text !== voice.name)) {
      select.replaceChildren(...options.map(({ voiceId, name }) => {
        const option = createEl(doc, 'option', undefined, name);
        option.value = voiceId;
        return option;
      }));
    }
    const voiceId = this._slotStates.get(activeSlot.slotId)?.voiceId;
    select.value = voices.some((voice) => voice.voiceId === voiceId) ? voiceId! : '';
  }

  private renderModelDrawer(existing: HTMLElement | null): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const declaredSlots = this.getDeclaredSlots();
    const activeSlot =
      declaredSlots.find((s) => s.slotId === this._activeDrawerSlotId) ?? declaredSlots[0];

    const canSeed = typeof this.scope?.client?.aiConfig?.seedFromAccountDefault === 'function';
    if (existing && activeSlot && existing.dataset.slotId === activeSlot.slotId && existing.lang === this._locale
        && Boolean(existing.querySelector('[data-shell-action="seed-account-default"]')) === canSeed) {
      const seed = existing.querySelector<HTMLButtonElement>('[data-shell-action="seed-account-default"]');
      if (seed) {
        seed.disabled = this._drawerSeeding || this._drawerSaving;
        seed.textContent = this._drawerSeeding ? copy.applyingAccountDefaults : copy.applyAccountDefaultsCta;
      }
      this.updateSlotPicker(existing.querySelector<HTMLElement>('.drawer-body')!, activeSlot);
      return existing;
    }

    const backdrop = createEl(doc, 'div', 'drawer-backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', copy.modelsDrawerTitle);
    backdrop.setAttribute('data-shell-part', 'model-drawer');
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) this.closeModelDrawer();
    });
    if (!activeSlot) {
      return backdrop;
    }
    backdrop.dataset.slotId = activeSlot.slotId;
    backdrop.lang = this._locale;

    const drawer = createEl(doc, 'aside', 'drawer');
    const header = createEl(doc, 'div', 'drawer-header');
    const titleBox = createEl(doc, 'div', 'title-block');
    titleBox.appendChild(createEl(doc, 'h2', 'title', copy.modelsDrawerTitle));
    titleBox.appendChild(createEl(doc, 'p', 'subtitle', copy.modelsDrawerSubtitle));
    header.appendChild(titleBox);

    const closeBtn = createEl(doc, 'button', 'btn btn-ghost btn-sm', copy.close);
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => this.closeModelDrawer());
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    const body = createEl(doc, 'div', 'drawer-body');

    // Slot tabs
    if (declaredSlots.length > 1) {
      const tabs = createEl(doc, 'div', 'slot-tabs');
      tabs.setAttribute('role', 'tablist');
      for (const slot of declaredSlots) {
        const tabLabel = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
        const tab = createEl(doc, 'button', 'slot-tab', tabLabel);
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('data-slot-id', slot.slotId);
        tab.setAttribute('data-active', String(slot.slotId === activeSlot.slotId));
        tab.addEventListener('click', () => {
          this._activeDrawerSlotId = slot.slotId;
          this._drawerSearch = '';
          this.render();
          void this.loadDrawerData(slot.slotId);
        });
        tabs.appendChild(tab);
      }
      body.appendChild(tabs);
    }

    if (isSlotLocalOnly(activeSlot)) {
      const localBadge = createEl(doc, 'span', 'badge', copy.localOnlyBadge);
      localBadge.setAttribute('data-source', 'local');
      body.appendChild(localBadge);
    }

    // Explicit button to seed empty slots from account default models (P-MODEL-CONFIG-001)
    if (canSeed) {
      const seedBtn = createEl(
        doc,
        'button',
        'btn btn-secondary btn-sm btn-full',
        this._drawerSeeding ? copy.applyingAccountDefaults : copy.applyAccountDefaultsCta,
      );
      seedBtn.type = 'button';
      seedBtn.setAttribute('data-shell-action', 'seed-account-default');
      seedBtn.disabled = this._drawerSaving || this._drawerSeeding;
      seedBtn.addEventListener('click', () => {
        void this.seedSlotsFromAccountDefault();
      });
      body.appendChild(seedBtn);
    }

    this.appendSlotPicker(body, activeSlot, 'drawer');
    drawer.appendChild(body);
    backdrop.appendChild(drawer);
    return backdrop;
  }

  private populateDrawerCandidateList(container: HTMLElement, slot: NimiDeclaredAiSlot): void {
    const list = this.renderCandidateList(slot);
    if (container.firstElementChild?.isEqualNode(list)) return;
    const focused = this.root.activeElement;
    const candidateId = focused instanceof HTMLElement && container.contains(focused) ? focused.dataset.candidateId : null;
    container.replaceChildren(list);
    if (candidateId) {
      const replacement = Array.from(list.querySelectorAll<HTMLButtonElement>('button:enabled'))
        .find((button) => button.dataset.candidateId === candidateId);
      (replacement ?? container.parentElement?.querySelector<HTMLInputElement>('.search-input'))?.focus();
    }
  }

  private renderCandidateList(activeSlot: NimiDeclaredAiSlot): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    if (this._drawerLoading) return createEl(doc, 'p', 'subtitle', copy.loadingModels);

    const resource = this._slotSnapshots.get(activeSlot.slotId)?.effectiveSelections
      ?.find((entry) => entry.capabilityContract === activeSlot.capabilityContract)?.resource;
    let selectedId: string | undefined;
    if (resource?.oneofKind === 'local') selectedId = `local:${resource.local.loadoutRef}`;
    if (resource?.oneofKind === 'external') selectedId = externalCandidateId(resource.external.target);
    const currentCloud = resource?.oneofKind === 'cloud' ? resource.cloud : undefined;
    if (currentCloud) selectedId = cloudCandidateId(currentCloud.target);

    const results = this._slotCandidates.get(activeSlot.slotId);
    const allCandidates = results?.options ?? [];
    const candidates = allCandidates.map((item) => {
      if (!item.localLoadouts) return { ...item, targetId: item.id };
      // A portable local intent follows the Machine Loadout. It cannot pin a model.
      const local = resource?.oneofKind === 'local'
        ? item.localLoadouts.find((option) => option.loadoutRef === resource.local.loadoutRef)
        : item.localLoadouts.length === 1 ? item.localLoadouts[0] : undefined;
      return {
        ...item,
        title: local?.label || item.title,
        verificationState: local?.verificationState,
        targetId: local ? `local:${local.loadoutRef}` : undefined,
      };
    });
    const query = this._drawerSearch.trim().toLowerCase();
    const filtered = query ? candidates.filter((item) =>
      (item.cloudTarget && results?.search.toLowerCase() === query)
      || [item.id, item.title, item.subtitle, item.source].join(' ').toLowerCase().includes(query),
    ) : candidates;

    const truncated = results?.truncated.size;
    const list = createEl(doc, 'div', 'option-list');
    const selected = filtered.find((candidate) => selectedId !== undefined && candidate.targetId === selectedId
      && (!currentCloud || (
        candidate.cloudTarget?.target.wireDialect === currentCloud.target.target.wireDialect
        && candidate.cloudTarget?.target.providerBindingId === currentCloud.target.target.providerBindingId
      )));
    // DIRECT targets and previously discovered models may be outside the
    // returned page. Keep the actual binding visible without inventing a choice.
    if (!query && !selected && currentCloud && resolveSlotAllowedRoutes(activeSlot).has('cloud')) {
      const { connector, target } = currentCloud;
      const current = createEl(doc, 'div', 'current-cloud');
      current.append(
        createEl(doc, 'span', 'option-sub', copy.currentCloudModel),
        createEl(doc, 'strong', 'option-title', target.target.modelId),
        createEl(doc, 'span', 'option-sub', `${connector.label || connector.provider} · ${target.target.wireDialect}`),
      );
      list.append(current);
    }
    if (!filtered.length && !list.childElementCount) {
      const empty = query ? copy.noModelMatches : copy.noModelsAvailable;
      return createEl(doc, 'p', 'subtitle', truncated ? copy.refineModelSearch : empty);
    }
    for (const candidate of filtered) {
      const isSelected = candidate === selected;
      const btn = createEl(doc, 'button', 'option-card');
      btn.type = 'button';
      const blocked = candidate.cloudTarget?.state === 'blocked';
      btn.disabled = this._drawerSaving || this._drawerSeeding || blocked;
      btn.setAttribute('data-candidate-id', candidate.id);
      btn.setAttribute('data-selected', String(isSelected));
      btn.setAttribute('aria-pressed', String(isSelected));

      const top = createEl(doc, 'div', 'option-top');
      top.appendChild(createEl(doc, 'span', 'option-title', candidate.title));
      const badges = createEl(doc, 'span', 'badge-row');
      const srcBadge = createEl(doc, 'span', 'badge', copy.sourceLabels[candidate.source]);
      srcBadge.setAttribute('data-source', candidate.source);
      badges.appendChild(srcBadge);
      if (candidate.verificationState) {
        const vBadge = createEl(
          doc,
          'span',
          'badge',
          candidate.verificationState === 'verified' ? copy.verifiedLabel : copy.unverifiedLabel,
        );
        vBadge.setAttribute('data-verify', candidate.verificationState);
        badges.appendChild(vBadge);
      }
      top.appendChild(badges);
      btn.appendChild(top);
      if (candidate.subtitle) {
        btn.appendChild(createEl(doc, 'span', 'option-sub', candidate.subtitle));
      }
      btn.addEventListener('click', () => {
        void this.selectSlotCandidate(activeSlot.slotId, candidate.id);
      });
      list.appendChild(btn);
      if (blocked) {
        btn.appendChild(createEl(doc, 'span', 'option-sub', copy.blockedModel));
        const reasons = candidate.cloudTarget?.reasons ?? [];
        if (reasons.length) {
          const details = createEl(doc, 'details');
          details.append(createEl(doc, 'summary', undefined, copy.technicalDetails), doc.createTextNode(reasons.join(', ')));
          list.appendChild(details);
        }
      }
    }
    if (truncated) list.appendChild(createEl(doc, 'p', 'subtitle', copy.refineModelSearch));
    return list;
  }
}
