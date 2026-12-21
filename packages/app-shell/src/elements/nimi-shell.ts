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
import { loadAgentCenter, type AgentCenterMount, type SolePartnerHeaderInfo } from '../browser/center-loader.js';
import type { NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { hasElectronRuntime, openDesktopIntent } from '../core/renderer-bridge.js';
import {
  buildThemePalette,
  resolveSurfaceTone,
  type NimiShellThemePalette,
} from '../core/theme.js';
import {
  createShellTunnelTransportAdapter,
  extractSdkRemoteTunnelClient,
} from '../core/tunnel-adapter.js';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAiSlotAllowedRoute,
  type NimiAppScope,
  type NimiCenterPrompt,
  type NimiCenterTarget,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiDeclaredAiSlot,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellAccessMode,
  type NimiShellBootstrap,
  type NimiShellBootstrapHighlight,
  type NimiShellElement,
  type NimiShellEvents,
  type NimiShellLocale,
  type NimiShellRequireRuntimeOptions,
  type NimiShellResolvedTone,
  type NimiShellSlotSource,
  type NimiShellSlotState,
  type NimiShellTunnelStatus,
  type NimiShellTunnelTransport,
} from '../core/types.js';
import { createWebNimiAppSession } from '../core/web.js';
import {
  registerShellHost,
  unregisterShellHost,
  type NimiShellInternalHost,
} from './shell-registry.js';
import { createCloudModelActions } from './cloud-model-actions.js';
import { centerIcon } from './center-icons.js';
import { attachConstructableSheets, type AdoptedSheetPair } from './styles.js';

type SlotConfig = Pick<NimiAIConfigSnapshot, 'config' | 'revision'> &
  Partial<Pick<NimiAIConfigSnapshot, 'effectiveSelections'>> & { readonly saved?: true };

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
    current?: NimiPortableAppAIConfigIntent,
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
  return (slot, current) => createNimiCloudAIConfigCapabilityIntent({
    capabilityContract: slot.capabilityContract,
    connectorRef,
    target,
    requiredFeatures: [...(slot.requiredFeatures ?? [])],
    defaults: current && readDefaultsFromIntent(current),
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

function sanitizeSingleLineText(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/u.test(trimmed) || [...trimmed].length > maxChars) {
    return undefined;
  }
  return trimmed;
}

function sanitizeBootstrapHighlights(raw: unknown): readonly NimiShellBootstrapHighlight[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const items: NimiShellBootstrapHighlight[] = [];
  for (const entry of raw) {
    if (items.length >= 4) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as { title?: unknown; description?: unknown };
    const title = sanitizeSingleLineText(record.title, 80);
    if (!title) continue;
    const description = sanitizeSingleLineText(record.description, 200);
    items.push(Object.freeze(description ? { title, description } : { title }));
  }
  return items.length > 0 ? Object.freeze(items) : undefined;
}

function readAppDescription(input: NimiShellBootstrap) {
  return {
    tagline: sanitizeSingleLineText(input.tagline, 120),
    description: sanitizeSingleLineText(input.description, 280),
    highlights: sanitizeBootstrapHighlights(input.highlights),
  };
}

function sameCenterPrompt(a: NimiCenterPrompt | null, b: NimiCenterPrompt | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.feature === b.feature && a.action === b.action && a.slotId === b.slotId;
}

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

function slotAllowedRoutesKey(slot: NimiDeclaredAiSlot): string {
  return [...resolveSlotAllowedRoutes(slot)].sort().join(',');
}

function sameDeclaredSlotBinding(prev: NimiDeclaredAiSlot, next: NimiDeclaredAiSlot): boolean {
  return (prev.recordSlotId?.trim() || prev.slotId) === (next.recordSlotId?.trim() || next.slotId)
    && prev.capabilityContract === next.capabilityContract
    && isSlotLocalOnly(prev) === isSlotLocalOnly(next)
    && slotAllowedRoutesKey(prev) === slotAllowedRoutesKey(next)
    && JSON.stringify(prev.requiredFeatures ?? null) === JSON.stringify(next.requiredFeatures ?? null);
}

function readDefaultsFromIntent(intent: NimiPortableAppAIConfigIntent): NimiJsonObject | undefined {
  const defaults = runtimeAIConfigStructToJson(intent.defaults);
  return Object.keys(defaults).length ? defaults : undefined;
}

function readVoiceIdFromIntent(intent: NimiPortableAppAIConfigIntent | undefined): string | undefined {
  if (intent?.capabilityContract !== 'audio.synthesize') return undefined;
  const voiceId = readDefaultsFromIntent(intent)?.voiceId;
  return typeof voiceId === 'string' && voiceId.trim() ? voiceId : undefined;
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
  const route = intent?.route.oneofKind;
  const posture = route && !resolveSlotAllowedRoutes(slot).has(route)
    ? `${route}-configuration-blocked`
    : modelConfigCapabilityPosture(intent, selection ?? null);
  const label = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
  const voiceId = readVoiceIdFromIntent(intent);
  const voiceName = voiceId ? voices.find((v) => v.voiceId === voiceId)?.name ?? voiceId : undefined;

  let source: NimiShellSlotSource = 'unset';
  let modelName = '';
  let verificationState: NimiShellSlotState['verificationState'];

  if (selection?.resource?.oneofKind === 'local') {
    source = 'local';
    modelName = selection.resource.local.label || selection.resource.local.loadoutRef;
    verificationState = selection.verificationState ?? selection.resource.local.verificationState;
  } else if (selection?.resource?.oneofKind === 'external') {
    source = 'local-service';
    modelName =
      selection.resource.external.target.displayName
      || selection.resource.external.target.modelName
      || selection.resource.external.target.targetRef;
    verificationState = selection.verificationState ?? selection.resource.external.target.verificationState;
  } else if (selection?.resource?.oneofKind === 'cloud') {
    source = 'cloud';
    modelName =
      selection.resource.cloud.target.label
      || selection.resource.cloud.target.target.modelId;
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

  const ready =
    posture === 'local-configured'
    || posture === 'cloud-configured'
    || posture === 'external-configured';

  return Object.freeze({
    slotId: slot.slotId,
    capabilityContract: slot.capabilityContract,
    label,
    modelName,
    source,
    ...(verificationState ? { verificationState } : {}),
    posture,
    ready,
    ...(isSlotLocalOnly(slot) ? { localOnly: true } : {}),
    ...(voiceId ? { voiceId } : {}),
    ...(voiceName ? { voiceName } : {}),
  });
}

type SlotTriState = 'ready' | 'unset' | 'blocked';

function classifySlotPosture(state: NimiShellSlotState | undefined): SlotTriState {
  if (!state || state.posture === 'not-configured' || state.source === 'unset') return 'unset';
  return state.ready ? 'ready' : 'blocked';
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
    || previous.ready !== next.ready
    || previous.localOnly !== next.localOnly
    || previous.voiceId !== next.voiceId
    || previous.voiceName !== next.voiceName
  );
}

const DOCK_STORAGE_KEY = 'nimi:shell:dock-pos:v1';
const DOCK_EXPANDED_WIDTH_PX = 44;
const DOCK_SIZE_PX = 46;
const DOCK_EDGE_MARGIN_PX = 0;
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
  static readonly observedAttributes = ['app-id', 'access-mode', 'surface-tone', 'hide-handle', 'hide-models', 'hide-agents'];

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
  private _unexpectedSessionLoss = false;
  private _revocationLock = false;
  private _manualDisconnect = false;
  private _manualSignOut = false;
  private _centerTarget: NimiCenterTarget | null = null;
  private _centerPrompt: NimiCenterPrompt | null = null;
  private _centerPromptKind: 'auth' | 'slot' | null = null;
  private _headerPopover: 'none' | 'connection' | 'access' = 'none';
  private _openConnectionsFailed = false;
  private _pendingConfirm: 'disconnect' | 'sign-out' | null = null;
  private _checkingConnection = false;
  private _toastMessage: string | null = null;
  private _toastTimer: ReturnType<typeof setTimeout> | null = null;
  private _agentHost: HTMLElement | null = null;
  private _agentMount: AgentCenterMount | null = null;
  private _solePartnerHeader: SolePartnerHeaderInfo | null = null;
  private _dockSide: 'left' | 'right' = 'right';
  private _dockYRatio = DOCK_DEFAULT_Y_RATIO;
  private _dockDragging = false;
  private _dockDragX: number | null = null;
  private _dockDragY: number | null = null;
  private _dockSnapTargetLeftPx: number | null = null;
  private _dockSnapTimer: ReturnType<typeof setTimeout> | null = null;
  private _detachDockDragListeners: (() => void) | null = null;
  private _tunnelTransport: NimiShellTunnelTransport | null = null;
  private _tunnelEpoch = 0;
  private _tunnelStatus: NimiShellTunnelStatus | null = null;
  private _autoAttachedTunnelScope: NimiAppScope | null = null;
  private _refreshingTunnelStatus = false;
  private _wakingApp = false;
  private _activeDrawerSlotId: string | null = null;
  private _drawerSearch = '';
  private _overviewSearch = '';
  private _declaredSlotsOverride: readonly NimiDeclaredAiSlot[] | null = null;
  private _drawerLoading = false;
  private _drawerSaving = false;
  private _drawerSeeding = false;
  private _drawerError: string | null = null;
  private _drawerNotice: string | null = null;
  private _slotSnapshots = new Map<string, SlotConfig>();
  private _slotReads = new Map<string, symbol>();
  private _inflightSlotReads = new Map<
    string,
    {
      readonly scope: NimiAppScope;
      readonly epoch: number;
      readonly read: symbol;
      readonly promise: Promise<{
        readonly applied: boolean;
        readonly entries: readonly { readonly slotId: string; readonly changed: boolean; readonly state: NimiShellSlotState }[];
      }>;
    }
  >();
  private _slotReadFailed = new Set<string>();
  private _slotStates = new Map<string, NimiShellSlotState>();
  private _slotCandidates = new Map<string, SlotCandidates>();
  private _candidateLoads = new Map<string, symbol>();
  private _slotPresetVoices = new Map<string, readonly NimiAppAIConfigPresetVoiceOption[]>();
  private _slotCacheEpoch = 0;
  private _slotChannel: BroadcastChannel | null = null;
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
  private _onWindowResize: (() => void) | null = null;
  private _drawerReturnFocus: { readonly deep: HTMLElement | null; readonly host: HTMLElement | null } | null = null;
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
    this.syncSlotChannel();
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
    this._ready = false;
    this._lastScope = null;
    this._lastViewKey = null;
    this.clearPrivateSlotCaches();
    this.removeDock();
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    this._toastMessage = null;
    this._headerPopover = 'none';
    this._pendingConfirm = null;
    this.container.querySelector('dialog')?.close();
    this.container.replaceChildren();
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
    this.syncSlotChannel();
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
    const epoch = this._tunnelEpoch;
    this._refreshingTunnelStatus = true;
    void transport
      .getStatus()
      .then((status) => {
        if (this._tunnelEpoch !== epoch) return;
        this.setTunnelStatus(status);
      })
      .catch(() => undefined)
      .finally(() => {
        if (this._tunnelEpoch === epoch) this._refreshingTunnelStatus = false;
      });
  }

  attachTunnelTransport(transport: NimiShellTunnelTransport | null): void {
    this._tunnelEpoch++;
    this._refreshingTunnelStatus = false;
    this._tunnelStatus = null;
    this._wakingApp = false;
    this._tunnelTransport = transport;
    const bridge = this.getPreloadBridge();
    bridge?.attachTransport(transport);
    this.refreshTunnelStatus();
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
    if (
      status?.state === 'ready'
      && this._centerPromptKind === 'auth'
      && this.scope
      && !this.scope.signal.aborted
      && !this._snapshot.pendingRevocation
    ) {
      this._centerPrompt = null;
      this._centerPromptKind = null;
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

  setDeclaredSlots(slots: readonly NimiDeclaredAiSlot[]): void {
    const previous = this.getDeclaredSlots();
    if (
      previous.length === slots.length
      && previous.every((prev, index) => {
        const next = slots[index]!;
        return prev.slotId === next.slotId
          && (prev.recordSlotId ?? '') === (next.recordSlotId ?? '')
          && prev.capabilityContract === next.capabilityContract
          && (prev.label ?? '') === (next.label ?? '')
          && (prev.description ?? '') === (next.description ?? '')
          && prev.required === next.required
          && prev.localOnly === next.localOnly
          && JSON.stringify(prev.allowedRoutes ?? null) === JSON.stringify(next.allowedRoutes ?? null)
          && JSON.stringify(prev.requiredFeatures ?? null) === JSON.stringify(next.requiredFeatures ?? null);
      })
    ) {
      return;
    }
    const previousById = new Map(previous.map((slot) => [slot.slotId, slot]));
    const frozen = Object.freeze(slots.map((slot) => Object.freeze({ ...slot })));
    this._declaredSlotsOverride = frozen;
    if (this._agentMount && this.referenceVoiceSlotId(previous) !== this.referenceVoiceSlotId(frozen)) {
      this.disposeAgent();
    }
    const validSlotIds = new Set(frozen.map((slot) => slot.slotId));
    const validRecordIds = new Set(frozen.map((slot) => this.resolveRecordSlotId(slot)));
    const invalidatedSlotIds = new Set<string>();
    for (const slot of frozen) {
      const prev = previousById.get(slot.slotId);
      if (prev && !sameDeclaredSlotBinding(prev, slot)) {
        invalidatedSlotIds.add(slot.slotId);
      }
    }
    const trackedSlotIds = new Set([
      ...this._slotStates.keys(),
      ...this._slotCandidates.keys(),
      ...this._candidateLoads.keys(),
      ...this._slotPresetVoices.keys(),
    ]);
    for (const slotId of trackedSlotIds) {
      if (!validSlotIds.has(slotId)) {
        this._slotStates.delete(slotId);
        this._slotCandidates.delete(slotId);
        this._candidateLoads.delete(slotId);
        this._slotPresetVoices.delete(slotId);
      } else if (invalidatedSlotIds.has(slotId)) {
        this._slotCandidates.delete(slotId);
        this._candidateLoads.delete(slotId);
        this._slotPresetVoices.delete(slotId);
      }
    }
    for (const recordSlotId of [...this._slotSnapshots.keys()]) {
      if (!validRecordIds.has(recordSlotId)) {
        this._slotSnapshots.delete(recordSlotId);
        this._slotReads.delete(recordSlotId);
        this._inflightSlotReads.delete(recordSlotId);
        this._slotReadFailed.delete(recordSlotId);
      }
    }
    if (this._activeDrawerSlotId && !validSlotIds.has(this._activeDrawerSlotId)) {
      this._activeDrawerSlotId = null;
    }
    const activeOpenSlotId = this._activeDrawerSlotId ?? frozen[0]?.slotId;
    if (activeOpenSlotId && invalidatedSlotIds.has(activeOpenSlotId)) {
      this._drawerError = null;
      this._drawerNotice = null;
    }
    let needsRefresh = false;
    for (const slot of frozen) {
      const recordSlotId = this.resolveRecordSlotId(slot);
      if (this._slotSnapshots.has(recordSlotId)) {
        this.projectSlotState(slot);
        if (invalidatedSlotIds.has(slot.slotId) && slot.capabilityContract === 'audio.synthesize') {
          needsRefresh = true;
        }
      } else {
        if (invalidatedSlotIds.has(slot.slotId)) {
          this._slotStates.delete(slot.slotId);
        }
        if (!this._slotReads.has(recordSlotId)) {
          needsRefresh = true;
        }
      }
    }
    this.syncDeclaredSlotDefaults();
    this.syncSlotChannel();
    this.render();
    this.notifyInternal();
    if (needsRefresh && this.scope?.features.modelSettings && frozen.length > 0) {
      void this.refreshSlots();
    }
  }

  private resolveRecordSlotId(slot: NimiDeclaredAiSlot): string {
    return slot.recordSlotId?.trim() || slot.slotId;
  }

  private referenceVoiceSlotId(slots: readonly NimiDeclaredAiSlot[]): string | undefined {
    if (!this.scope?.features.modelSettings) return undefined;
    // Reference audio creation currently requires a cloud route. Never infer
    // a record from declaration order or use an undeclared default.
    const records = new Set(slots
      .filter(slot => slot.capabilityContract === 'voice.create' && resolveSlotAllowedRoutes(slot).has('cloud'))
      .map(slot => this.resolveRecordSlotId(slot)));
    if (records.has('main')) return 'main';
    return records.size === 1 ? records.values().next().value : undefined;
  }

  private getSlotsForRecord(recordSlotId: string): readonly NimiDeclaredAiSlot[] {
    return this.getDeclaredSlots().filter((slot) => this.resolveRecordSlotId(slot) === recordSlotId);
  }

  private isSlotAttentionNeeded(slot: NimiDeclaredAiSlot): boolean {
    const posture = classifySlotPosture(this.getSlotState(slot.slotId) ?? undefined);
    return posture === 'blocked' || (posture === 'unset' && slot.required !== false);
  }

  private hasModelSection(): boolean {
    return !!this.scope?.features.modelSettings && !this.hasAttribute('hide-models') && this.getDeclaredSlots().length > 0;
  }

  private hasAgentSection(): boolean {
    return !!(this.scope?.features.localAgents || this.scope?.features.agentManagement) && !this.hasAttribute('hide-agents');
  }

  private hasOverviewSection(hasModels: boolean, hasAgents: boolean): boolean {
    if (!this.scope) return false;
    // Overview is meaningful only when aggregating across domains (AI Models + Partners)
    // or across multiple declared AI slots. Single-domain Apps open directly to their surface.
    if (hasModels && hasAgents) return true;
    if (hasModels && this.getDeclaredSlots().length > 1) return true;
    return false;
  }

  private defaultCenterSection(): 'overview' | 'models' | 'agents' | 'account' {
    if (!this.scope) return 'account';
    const hasModels = this.hasModelSection();
    const hasAgents = this.hasAgentSection();
    if (this.hasOverviewSection(hasModels, hasAgents)) return 'overview';
    if (hasModels) return 'models';
    if (hasAgents) return 'agents';
    return 'account';
  }

  private isCurrentTarget(target: NimiCenterTarget): boolean {
    const current = this._centerTarget;
    if (!current) return false;
    const defaultSection = this.defaultCenterSection();
    if ((target.section ?? defaultSection) !== (current.section ?? defaultSection)) return false;
    if (target.section === 'models' && target.slotId !== undefined) {
      return target.slotId === (this._activeDrawerSlotId ?? this.getDeclaredSlots()[0]?.slotId);
    }
    if (target.section === 'agents' && target.agentHandle) {
      return target.agentHandle === (this._agentMount?.selectedAgentHandle
        ?? (current.section === 'agents' ? current.agentHandle : undefined));
    }
    return true;
  }

  private flashToast(message: string): void {
    this._toastMessage = message;
    if (this._toastTimer !== null) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this._toastTimer = null;
      this._toastMessage = null;
      this.render();
    }, 3200);
    this.render();
  }

  private countAttentionItems(hasModels: boolean): number {
    let count = 0;
    if (hasModels) {
      for (const slot of this.getDeclaredSlots()) {
        if (this.isSlotAttentionNeeded(slot)) {
          count += 1;
        }
      }
    }
    if (this._tunnelStatus && this._tunnelStatus.state !== 'ready') {
      count += 1;
    }
    return count;
  }

  openCenter(target: NimiCenterTarget = {}): void {
    // A repeat activation must leave the search, IME input and unsaved edits intact,
    // while still applying a new contextual prompt if requested.
    if (this.isCurrentTarget(target)) {
      const nextPrompt = target.prompt ? { ...target.prompt } : null;
      if (nextPrompt && !sameCenterPrompt(this._centerPrompt, nextPrompt)) {
        this._centerPrompt = nextPrompt;
        this._centerPromptKind =
          target.section === 'models' && this.scope && !this.scope.signal.aborted ? 'slot' : 'auth';
        this.render();
      }
      return;
    }
    if (this._agentMount) {
      this._agentMount.requestLeave(() => this.navigateCenter(target));
    } else {
      this.navigateCenter(target);
    }
  }

  private navigateCenter(target: NimiCenterTarget): void {
    const slots = this.getDeclaredSlots();
    if (target.section === 'models' && target.slotId !== undefined
      && !slots.some(slot => slot.slotId === target.slotId)) {
      throw new RangeError('Unknown Nimi Center slot');
    }
    if (!this._centerTarget) this._drawerReturnFocus = this.captureFocusTarget();
    if (target.section === 'agents' && this._agentHost) this.disposeAgent();
    if (target.section === 'models' && target.slotId) this._activeDrawerSlotId = target.slotId;
    this._centerTarget = target;
    this._centerPrompt = target.prompt ? { ...target.prompt } : null;
    this._centerPromptKind = target.prompt
      ? (target.section === 'models' && this.scope && !this.scope.signal.aborted ? 'slot' : 'auth')
      : null;
    this._headerPopover = 'none';
    this._pendingConfirm = null;
    this._drawerSearch = '';
    if (target.section && target.section !== 'overview') {
      this._overviewSearch = '';
    }
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
  }

  closeCenter(): void {
    if (!this._centerTarget || this.isLightDomBlocked()) return;
    if (this._agentMount) this._agentMount.requestLeave(() => this.dismissCenter());
    else this.dismissCenter();
  }

  requireRuntime(options: NimiShellRequireRuntimeOptions = {}): NimiRequireRuntimeResult {
    const silent = Boolean(options.silent);
    const feature = options.feature?.trim() || undefined;
    const action = options.action;
    const slotId = options.slotId?.trim() || undefined;
    const prompt: NimiCenterPrompt = {
      ...(feature ? { feature } : {}),
      ...(action ? { action } : {}),
      ...(slotId ? { slotId } : {}),
    };

    const { identity, runtime } = this._snapshot;
    if (this.isSessionRevokedLocked()) {
      if (!silent) {
        this.openCenter({ section: 'account', prompt });
      }
      return Object.freeze({
        ok: false as const,
        reason: 'revoked' as const,
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: !silent,
        ...(slotId ? { slotId } : {}),
      });
    }

    const scope = this.scope;
    const tunnelUnready = Boolean(this._tunnelStatus && this._tunnelStatus.state !== 'ready');
    if (
      identity.status === 'signed-in'
      && runtime.status === 'connected'
      && scope
      && !scope.signal.aborted
      && !tunnelUnready
    ) {
      if (slotId) {
        const declared = this.getDeclaredSlots().find((slot) => slot.slotId === slotId);
        if (!declared || !scope.features.modelSettings) {
          return Object.freeze({
            ok: false as const, reason: 'unavailable' as const,
            reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE, prompted: false, slotId,
          });
        }
        const recordSlotId = this.resolveRecordSlotId(declared);
        const posture = this._slotSnapshots.get(recordSlotId)?.effectiveSelections !== undefined
          ? classifySlotPosture(this.getSlotState(slotId) ?? undefined)
          : undefined;
        if (posture !== 'ready') {
          const reason = posture === 'unset' ? 'slot-unconfigured'
            : posture === 'blocked' ? 'slot-blocked'
            : this._slotReadFailed.has(recordSlotId) ? 'unavailable' : 'connecting';
          const prompted = !silent && reason !== 'connecting' && this.hasModelSection();
          if (prompted) this.openCenter({ section: 'models', slotId, prompt: { ...prompt, slotId } });
          return Object.freeze({
            ok: false as const, reason, reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE, prompted, slotId,
          });
        }
      }
      return Object.freeze({ ok: true as const, scope });
    }

    let reason: 'signed-out' | 'disconnected' | 'connecting' | 'unavailable';
    if (tunnelUnready) {
      reason = this._tunnelStatus?.state === 'waking' ? 'connecting' : 'unavailable';
    } else if (identity.status === 'checking') {
      reason = 'connecting';
    } else if (identity.status === 'signed-out') {
      reason = 'signed-out';
    } else if (identity.status === 'unavailable') {
      reason = 'unavailable';
    } else if (runtime.status === 'connecting' || runtime.status === 'recovering') {
      reason = 'connecting';
    } else if (runtime.status === 'unavailable') {
      reason = 'unavailable';
    } else {
      reason = 'disconnected';
    }

    if (!silent) {
      this.openCenter({ section: 'account', prompt });
    }
    return Object.freeze({
      ok: false as const,
      reason,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: !silent,
      ...(slotId ? { slotId } : {}),
    });
  }

  private dismissCenter(): void {
    const returnFocus = this._drawerReturnFocus;
    this._drawerReturnFocus = null;
    this._centerTarget = null;
    this._centerPrompt = null;
    this._centerPromptKind = null;
    this._headerPopover = 'none';
    this._pendingConfirm = null;
    if (this._toastTimer !== null) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }
    this._toastMessage = null;
    this._drawerSearch = '';
    this._overviewSearch = '';
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    this.restoreFocusTarget(returnFocus);
  }

  private disposeAgent(): void {
    this._agentMount?.dispose();
    this._agentMount = null;
    this._agentHost = null;
    this._solePartnerHeader = null;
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
        const dockTrigger = this.root.querySelector<HTMLElement>('[data-shell-part="dock-trigger"]');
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

  private syncSlotChannel(): void {
    const { identity, pendingRevocation, issue } = this._snapshot;
    const { appId } = this._bootstrap;
    // Desktop identities may only have display details. Never send a snapshot
    // or credentials between windows. Each reader uses its own bound client.
    const name = this.isConnected && appId && this.scope?.features.modelSettings
      && identity.status === 'signed-in' && !pendingRevocation
      && !REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '') && this.getDeclaredSlots().length
      ? `nimi.ai-config:${JSON.stringify([appId, identity.user?.accountId])}`
      : null;
    if (this._slotChannel?.name === name) return;
    this._slotChannel?.close();
    this._slotChannel = null;
    if (!name || typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel(name);
    this._slotChannel = channel;
    channel.onmessage = ({ data }) => {
      if (channel !== this._slotChannel || this.scope?.signal.aborted || typeof data !== 'string') return;
      void this.refreshSlot(data);
    };
  }

  private clearModelData(): void {
    this._slotCacheEpoch += 1;
    this._slotSnapshots.clear();
    this._slotStates.clear();
    this._slotReads.clear();
    this._inflightSlotReads.clear();
    this._slotReadFailed.clear();
    this._slotCandidates.clear();
    this._candidateLoads.clear();
    this._slotPresetVoices.clear();
    this.syncDeclaredSlotDefaults();
  }

  private clearPrivateSlotCaches(): void {
    this._slotChannel?.close();
    this._slotChannel = null;
    this.disposeAgent();
    this.clearModelData();
    this._centerTarget = null;
    this._centerPrompt = null;
    this._centerPromptKind = null;
    this._drawerReturnFocus = null;
    this._activeDrawerSlotId = null;
    this._drawerSearch = '';
    this._drawerLoading = false;
    this._drawerSaving = false;
    this._drawerSeeding = false;
    this._drawerError = null;
    this._drawerNotice = null;
  }

  private fetchRecordSnapshot(
    recordSlotId: string,
    slotsForRecord: readonly NimiDeclaredAiSlot[],
    capturedScope: NimiAppScope | null = this.scope,
    capturedEpoch: number = this._slotCacheEpoch,
  ): Promise<{
    readonly applied: boolean;
    readonly entries: readonly { readonly slotId: string; readonly changed: boolean; readonly state: NimiShellSlotState }[];
  }> {
    if (!capturedScope?.features.modelSettings || !capturedScope.client?.aiConfig || slotsForRecord.length === 0) {
      return Promise.resolve({ applied: false, entries: [] });
    }
    const client = capturedScope.client;
    const read = Symbol();
    this._slotReads.set(recordSlotId, read);
    const run = async (): Promise<{
      readonly applied: boolean;
      readonly entries: readonly { readonly slotId: string; readonly changed: boolean; readonly state: NimiShellSlotState }[];
    }> => {
      try {
        const snap = await client.aiConfig.get({ slotId: recordSlotId });
        if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch || this._slotReads.get(recordSlotId) !== read) {
          return { applied: false, entries: [] };
        }
        const voiceSlots = slotsForRecord.filter((slot) => slot.capabilityContract === 'audio.synthesize');
        const shouldLoadVoices = Boolean(
          snap.config
          && voiceSlots.length > 0
          && (slotsForRecord.length === 1
            || snap.config.capabilities.some((entry) => entry.capabilityContract === 'audio.synthesize')),
        );
        let voices: readonly NimiAppAIConfigPresetVoiceOption[] | undefined;
        if (shouldLoadVoices) {
          const voicesRes = await client.aiConfig
            .listOptions({ kind: 'preset-voices', slotId: recordSlotId })
            .catch(() => null);
          if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
            return { applied: false, entries: [] };
          }
          if (voicesRes && voicesRes.kind === 'preset-voices') {
            voices = voicesRes.options;
          }
        }
        // A missing record has revision zero. Recreated records get a fresh
        // nonzero revision above the previous one.
        if (this._slotReads.get(recordSlotId) !== read) return { applied: false, entries: [] };
        const current = this._slotSnapshots.get(recordSlotId);
        if (current && snap.revision !== '0' && BigInt(snap.revision) < BigInt(current.revision)) {
          return { applied: false, entries: [] };
        }
        // Preserve the identity of a continuously empty slot. An intervening
        // creation and deletion must produce a different empty snapshot.
        this._slotReadFailed.delete(recordSlotId);
        if (snap.revision !== '0' || current?.revision !== '0' || current.effectiveSelections === undefined) {
          this._slotSnapshots.set(recordSlotId, snap);
        }
        for (const voiceSlot of voiceSlots) {
          if (voices) this._slotPresetVoices.set(voiceSlot.slotId, voices);
          else this._slotPresetVoices.delete(voiceSlot.slotId);
        }
        const entries = slotsForRecord.map((slot) => {
          const projected = this.projectSlotState(slot);
          return { slotId: slot.slotId, changed: projected.changed, state: projected.state };
        });
        return { applied: true, entries };
      } catch (error) {
        if (
          this.scope === capturedScope
          && this._slotCacheEpoch === capturedEpoch
          && this._slotReads.get(recordSlotId) === read
          && this._slotSnapshots.get(recordSlotId)?.effectiveSelections === undefined
        ) {
          this._slotReadFailed.add(recordSlotId);
        }
        throw error;
      }
    };
    const promise = run();
    const inflight = { scope: capturedScope, epoch: capturedEpoch, read, promise };
    this._inflightSlotReads.set(recordSlotId, inflight);
    void promise.then(
      () => {
        if (this._inflightSlotReads.get(recordSlotId) === inflight) {
          this._inflightSlotReads.delete(recordSlotId);
        }
      },
      () => {
        if (this._inflightSlotReads.get(recordSlotId) === inflight) {
          this._inflightSlotReads.delete(recordSlotId);
        }
      },
    );
    return promise;
  }

  private async refreshSlotInternal(slotIdOrRecordId: string, allowEpochRetry = true): Promise<ReadonlySet<string>> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const emitted = new Set<string>();
    if (!capturedScope?.features.modelSettings) return emitted;
    const matchedSlot = this.getDeclaredSlots().find((entry) => entry.slotId === slotIdOrRecordId);
    const recordSlotId = matchedSlot ? this.resolveRecordSlotId(matchedSlot) : slotIdOrRecordId;
    const group = this.getSlotsForRecord(recordSlotId);
    if (group.length === 0) return emitted;
    const waitForSupersedingRead = async (ownPromise?: Promise<unknown>): Promise<void> => {
      let latest = this._inflightSlotReads.get(recordSlotId);
      while (
        latest
        && latest.promise !== ownPromise
        && latest.scope === capturedScope
        && latest.epoch === capturedEpoch
        && this.scope === capturedScope
        && this._slotCacheEpoch === capturedEpoch
      ) {
        const awaited = latest.promise;
        try {
          await awaited;
        } catch {
          // Failure state is recorded by the superseding read itself.
        }
        latest = this._inflightSlotReads.get(recordSlotId);
        if (latest?.promise === awaited) break;
      }
    };
    const pending = this._inflightSlotReads.get(recordSlotId);
    // Join the initial read. An explicit refresh after a write must supersede
    // any notification read that started before the write.
    if (this._slotSnapshots.get(recordSlotId)?.effectiveSelections === undefined && pending?.scope === capturedScope && pending.epoch === capturedEpoch) {
      await waitForSupersedingRead();
      return emitted;
    }
    let ownPromise: Promise<unknown> | null = null;
    try {
      const readPromise = this.fetchRecordSnapshot(recordSlotId, group, capturedScope, capturedEpoch);
      ownPromise = readPromise;
      const result = await readPromise;
      if (!result.applied) {
        // If a concurrent newer read superseded ours on the same scope+epoch,
        // wait for it to finish populating _slotSnapshots / _slotReadFailed
        // without re-emitting its slot-change events.
        await waitForSupersedingRead(readPromise);
        if (
          allowEpochRetry
          && this.scope === capturedScope
          && !capturedScope.signal.aborted
          && this._slotCacheEpoch !== capturedEpoch
          && !this._slotSnapshots.has(recordSlotId)
        ) {
          return this.refreshSlotInternal(slotIdOrRecordId, false);
        }
        return emitted;
      }
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
        return emitted;
      }
      this.render();
      this.notifyInternal();
      for (const entry of result.entries) {
        if (entry.changed && this._slotStates.get(entry.slotId) === entry.state) {
          emitted.add(entry.slotId);
          this.dispatchEvent(
            new CustomEvent('nimi:slot-change', {
              bubbles: true,
              composed: true,
              detail: { slotId: entry.slotId, slot: entry.state },
            }),
          );
        }
      }
    } catch {
      // If a concurrent newer read superseded this failed read on the same
      // scope+epoch, wait for it to settle so unobserved slot state never
      // appears ready while the superseding read is still in flight.
      if (ownPromise) {
        await waitForSupersedingRead(ownPromise);
      }
      if (
        allowEpochRetry
        && this.scope === capturedScope
        && !capturedScope.signal.aborted
        && this._slotCacheEpoch !== capturedEpoch
        && !this._slotSnapshots.has(recordSlotId)
        && !this._slotReadFailed.has(recordSlotId)
      ) {
        return this.refreshSlotInternal(slotIdOrRecordId, false);
      }
    }
    return emitted;
  }

  async refreshSlot(slotId: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    const pending = this.refreshSlotInternal(slotId);
    if (!signal) {
      await pending;
      return;
    }
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  private async refreshSlotsInternal(): Promise<ReadonlySet<string>> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const emitted = new Set<string>();
    const client = capturedScope?.features.modelSettings ? capturedScope.client : undefined;
    if (!client?.aiConfig) return emitted;
    const declared = this.getDeclaredSlots();
    const groups = new Map<string, NimiDeclaredAiSlot[]>();
    for (const slot of declared) {
      const recordSlotId = this.resolveRecordSlotId(slot);
      const list = groups.get(recordSlotId);
      if (list) list.push(slot);
      else groups.set(recordSlotId, [slot]);
    }
    const groupedEntries = [...groups.entries()];
    const results = await Promise.allSettled(
      groupedEntries.map(([recordSlotId, slots]) =>
        this.fetchRecordSnapshot(recordSlotId, slots, capturedScope, capturedEpoch),
      ),
    );
    if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) {
      return emitted;
    }
    this.syncDeclaredSlotDefaults();
    this.render();
    this.notifyInternal();
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value.applied) continue;
      for (const entry of result.value.entries) {
        if (entry.changed && this._slotStates.get(entry.slotId) === entry.state) {
          emitted.add(entry.slotId);
          this.dispatchEvent(
            new CustomEvent('nimi:slot-change', {
              bubbles: true,
              composed: true,
              detail: { slotId: entry.slotId, slot: entry.state },
            }),
          );
        }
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
    const client = capturedScope?.features.modelSettings ? capturedScope.client : undefined;
    if (!client?.aiConfig || typeof client.aiConfig.seedFromAccountDefault !== 'function'
      || this._drawerSaving || this._drawerSeeding) return;
    const declared = this.getDeclaredSlots();
    if (declared.length === 0) return;

    this._drawerSeeding = true;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    try {
      const grouped = new Map<string, { capabilityContracts: string[]; localOnly: boolean }>();
      for (const slot of declared) {
        const recordSlotId = this.resolveRecordSlotId(slot);
        const current = grouped.get(recordSlotId) ?? { capabilityContracts: [], localOnly: true };
        if (!current.capabilityContracts.includes(slot.capabilityContract)) {
          current.capabilityContracts.push(slot.capabilityContract);
        }
        if (!isSlotLocalOnly(slot)) current.localOnly = false;
        grouped.set(recordSlotId, current);
      }
      const seedResult = await client.aiConfig.seedFromAccountDefault({
        slots: [...grouped.entries()].map(([recordSlotId, group]) => ({
          slotId: recordSlotId,
          capabilityContracts: group.capabilityContracts,
          ...(group.localOnly ? { routePolicy: 'local-only' as const } : {}),
        })),
      });
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      for (const seededRecordSlotId of seedResult.seededSlots) this._slotChannel?.postMessage(seededRecordSlotId);
      const emitted = await this.refreshSlotsInternal();
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      if (seedResult.seededSlots.length > 0) {
        this._drawerNotice = getShellCopy(this._locale).accountDefaultsApplied;
      }
      for (const seededRecordSlotId of seedResult.seededSlots) {
        const matchingSlots = this.getSlotsForRecord(seededRecordSlotId);
        const targets = matchingSlots.length > 0 ? matchingSlots.map((slot) => slot.slotId) : [seededRecordSlotId];
        for (const targetSlotId of targets) {
          if (emitted.has(targetSlotId)) continue;
          const updated = this._slotStates.get(targetSlotId);
          if (updated) {
            this.dispatchEvent(
              new CustomEvent('nimi:slot-change', {
                bubbles: true,
                composed: true,
                detail: { slotId: targetSlotId, slot: updated },
              }),
            );
          }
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
    previous: SlotConfig,
    receipt: SlotConfig,
    scope: NimiAppScope | null,
    epoch: number,
  ): Promise<void> {
    const recordSlotId = this.resolveRecordSlotId(slot);
    this._slotChannel?.postMessage(recordSlotId);
    // A peer may have committed another change before this receipt arrived.
    // Keep any intervening projection until a fresh read resolves the order.
    const current = this._slotSnapshots.get(recordSlotId);
    const intervened = previous.revision === '0' ? current !== previous : current?.revision !== previous.revision;
    if (intervened) {
      await this.refreshSlotInternal(slot.slotId);
      return;
    }
    this._slotReads.delete(recordSlotId);
    this._inflightSlotReads.delete(recordSlotId);
    this._slotReadFailed.delete(recordSlotId);
    this._slotSnapshots.set(recordSlotId, { ...receipt, saved: true });
    for (const sibling of this.getSlotsForRecord(recordSlotId)) {
      this.projectSlotState(sibling);
    }
    this.render();
    this.notifyInternal();
    const emitted = await this.refreshSlotInternal(slot.slotId);
    if (this.scope !== scope || this._slotCacheEpoch !== epoch || emitted.has(slot.slotId)) return;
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
    const client = capturedScope?.features.modelSettings ? capturedScope.client : undefined;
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
    change: SlotCandidateOption['applyIntent'] | 'clear',
    direct = false,
  ): Promise<boolean> {
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    const client = capturedScope?.features.modelSettings ? capturedScope.client : undefined;
    if (!client?.aiConfig || this._drawerSaving || this._drawerSeeding) return false;
    const initialCurrentSlot = this.getDeclaredSlots().find((entry) => entry.slotId === slot.slotId);
    if (!initialCurrentSlot || !sameDeclaredSlotBinding(slot, initialCurrentSlot)) return false;
    const recordSlotId = this.resolveRecordSlotId(initialCurrentSlot);
    let slotSnapshot = this._slotSnapshots.get(recordSlotId);
    if (change === 'clear' && !slotSnapshot?.config) return false;
    this._drawerSaving = true;
    this._drawerError = null;
    this._drawerNotice = null;
    this.render();
    try {
      if (!slotSnapshot) {
        await this.fetchRecordSnapshot(recordSlotId, this.getSlotsForRecord(recordSlotId), capturedScope, capturedEpoch);
        if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return false;
        slotSnapshot = this._slotSnapshots.get(recordSlotId);
        if (!slotSnapshot) return false;
      }
      const currentSlot = this.getDeclaredSlots().find((entry) => entry.slotId === slot.slotId);
      if (!currentSlot || !sameDeclaredSlotBinding(slot, currentSlot)) return false;
      const target = { slotId: recordSlotId, expectedRevision: slotSnapshot.revision };
      let result;
      if (change === 'clear') {
        const existingCapabilities = slotSnapshot.config?.capabilities ?? [];
        const remainingCapabilities = existingCapabilities.filter(
          (intent) => intent.capabilityContract !== currentSlot.capabilityContract,
        );
        if (existingCapabilities.length > 0 && remainingCapabilities.length === existingCapabilities.length) {
          return false;
        }
        if (remainingCapabilities.length > 0) {
          result = await client.aiConfig.overwrite({ ...target, capabilities: remainingCapabilities });
        } else {
          result = await client.aiConfig.deleteSlot(target);
        }
      } else {
        const capabilities = [...(slotSnapshot.config?.capabilities ?? [])];
        const index = capabilities.findIndex((intent) => intent.capabilityContract === currentSlot.capabilityContract);
        const next = change(currentSlot, capabilities[index]);
        const allowedRoutes = resolveSlotAllowedRoutes(currentSlot);
        const routeKind = next.route.oneofKind;
        if (
          (routeKind === 'local' && !allowedRoutes.has('local'))
          || (routeKind === 'cloud' && !allowedRoutes.has('cloud'))
          || (routeKind === 'external' && !allowedRoutes.has('external'))
        ) {
          return false;
        }
        if (index < 0) capabilities.push(next);
        else capabilities[index] = next;
        result = await client.aiConfig.overwrite({ ...target, capabilities });
      }
      if (this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return false;
      if (result.outcome === 'conflict') {
        this._drawerError = getShellCopy(this._locale).modelRevisionConflict;
        await this.refreshSlotInternal(slot.slotId);
        return false;
      }
      const receipt = result.outcome === 'deleted'
        ? { config: null, revision: result.revision, effectiveSelections: [] }
        : { config: result.config, revision: result.revision };
      await this.acceptSlotWrite(slot, slotSnapshot, receipt, capturedScope, capturedEpoch);
      return true;
    } catch (error) {
      if (this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
        const copy = getShellCopy(this._locale);
        const { actionHint, reasonCode } = extractNimiErrorFields(error);
        if (change === 'clear' && (reasonCode === 'AI_CONFIG_NOT_FOUND' || reasonCode === 'ai-config-not-found')) {
          this._drawerError = copy.modelRevisionConflict;
          await this.refreshSlotInternal(slot.slotId);
        } else if (change === 'clear') {
          this._drawerError = copy.clearModelFailed;
        } else if (actionHint === 'configure_azure_model_deployment' || actionHint === 'configure_bedrock_model_invocation') {
          this._drawerError = copy.cloudBindingRequired;
        } else {
          this._drawerError = direct && (reasonCode === 'AI_CONFIG_INVALID' || reasonCode === 'ai-config-invalid')
            ? copy.directModelInvalid
            : copy.modelSaveFailed;
        }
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
    const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId);
    if (slot?.capabilityContract !== 'audio.synthesize') return;
    await this.saveSlotChoice(slot, (_, current) => {
      const baseIntent = current ?? createNimiLocalAIConfigCapabilityIntent({
        capabilityContract: slot.capabilityContract,
        requiredFeatures: [...(slot.requiredFeatures ?? [])],
      });
      const nextDefaults: Record<string, NimiJsonValue> = { ...readDefaultsFromIntent(baseIntent) };
      if (voiceId) {
        nextDefaults.voiceId = voiceId;
      } else {
        delete nextDefaults.voiceId;
      }
      return {
        capabilityContract: baseIntent.capabilityContract,
        requiredFeatures: [...baseIntent.requiredFeatures],
        route: baseIntent.route,
        ...(Object.keys(nextDefaults).length > 0
          ? {
              defaults: nimiRuntimeJsonToProtoStruct(nextDefaults),
            }
          : {}),
      };
    });
  }

  triggerSignIn(): void {
    if (!this._session || this._session.account.kind !== 'app-session') return;
    this._manualDisconnect = false;
    this._manualSignOut = false;
    void this._session.account.signIn();
  }

  triggerSignOut(): void {
    if (!this._session || this._session.account.kind !== 'app-session') return;
    this._manualDisconnect = true;
    this._manualSignOut = true;
    this._hadPrivateSession = false;
    this._unexpectedSessionLoss = false;
    this._revocationLock = false;
    this._autoAttachedTunnelScope = null;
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
    this._autoAttachedTunnelScope = null;
    this.attachTunnelTransport(null);
    this.getPreloadBridge()?.setUnavailable({
      reasonCode: 'TUNNEL_DISCONNECTED',
      message: 'Disconnected from your Nimi PC.',
    });
    this._session.disconnectRuntime();
  }

  triggerOpenAccountOwner(): void {
    if (!this._session || this._session.account.kind !== 'home-managed') return;
    void this._session.account.openAccountOwner();
  }

  triggerCheckAgain(): void {
    if (this._tunnelStatus) this.refreshTunnelStatus();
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
    const { locales, ...base } = fromScript;
    const zh = locales?.zh;
    const zhName = sanitizeSingleLineText(zh?.displayName, 120);
    return Object.freeze({
      ...base,
      ...readAppDescription(base),
      ...(zh && zhName ? { locales: { zh: { displayName: zhName, ...readAppDescription(zh) } } } : {}),
      ...(attrAppId ? { appId: attrAppId } : {}),
      ...(accessMode ? { accessMode } : {}),
      ...(surfaceTone ? { surfaceTone } : {}),
    });
  }

  private get appPresentation() {
    return this._locale === 'zh' && this._bootstrap.locales?.zh
      ? this._bootstrap.locales.zh
      : this._bootstrap;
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
        }, {
          current: () => this._centerTarget,
          restore: (target) => {
            if (!this.isConnected || !target || typeof target !== 'object') return;
            if (!('section' in target)) this.openCenter();
            else if (target.section === 'overview' || target.section === 'account' || target.section === 'agents') {
              this.openCenter({ section: target.section });
            } else if (target.section === 'models') {
              const slot = 'slotId' in target && this.getDeclaredSlots().find(s => s.slotId === target.slotId);
              this.openCenter(slot ? { section: 'models', slotId: slot.slotId } : { section: 'models' });
            }
          },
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
        this.clearPrivateSlotCaches();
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

    const reasonCode = next.issue?.reasonCode;
    if (next.runtime.status === 'disconnected' && next.runtime.reason) {
      this._manualDisconnect = true;
      if (next.runtime.reason === 'signed-out') {
        this._manualSignOut = true;
        this._unexpectedSessionLoss = false;
        this._revocationLock = false;
      }
    }
    if (
      next.identity.status === 'signed-in'
      && !next.pendingRevocation
      && !REVOCATION_REASON_CODES.has(reasonCode ?? '')
    ) {
      this._manualSignOut = false;
      this._unexpectedSessionLoss = false;
      if (next.runtime.status === 'connected' || previous.identity.status !== 'signed-in') {
        this._revocationLock = false;
      }
    }

    if (next.runtime.status === 'connected') {
      this._manualDisconnect = false;
      this._hadPrivateSession = true;
      const tunnelReady = !this._tunnelStatus || this._tunnelStatus.state === 'ready';
      if (this._centerPromptKind === 'auth' && !next.pendingRevocation && tunnelReady) {
        this._centerPrompt = null;
        this._centerPromptKind = null;
      }
    }
    this.syncAutoTunnelTransport(next);

    // Unified revocation / pause detection (applies identically to auth-required and guest-preview)
    const unexpectedSignOut =
      this._hadPrivateSession && next.identity.status === 'signed-out' && !this._manualSignOut;
    const revokedOrPaused =
      REVOCATION_REASON_CODES.has(reasonCode ?? '')
      || unexpectedSignOut;

    const transitionedToSignedOut =
      next.identity.status === 'signed-out'
      && (previous.identity.status !== 'signed-out'
        || this._slotSnapshots.size > 0
        || this._slotCandidates.size > 0
        || this._slotPresetVoices.size > 0
        || this._hadPrivateSession);

    if (revokedOrPaused) {
      // NEVER reset `this._admittedAccountId`: a subsequent sign-in by a different account must reload!
      if (unexpectedSignOut) {
        this._unexpectedSessionLoss = true;
      }
      this._revocationLock = true;
      this._hadPrivateSession = false;
      this.clearPrivateSlotCaches();
      this._autoAttachedTunnelScope = null;
      this.attachTunnelTransport(null);
      this.getPreloadBridge()?.setUnavailable({
        reasonCode: reasonCode || 'RUNTIME_CLIENT_SOURCE_PAUSED',
        message: next.issue?.message || 'App tunnel access is paused or revoked.',
      });
      if (unexpectedSignOut || previous.issue?.reasonCode !== reasonCode) {
        this.dispatchEvent(
          new CustomEvent('nimi:revoked', {
            bubbles: true,
            composed: true,
            detail: { reasonCode },
          }),
        );
      }
    } else {
      if (transitionedToSignedOut) {
        // NEVER reset `this._admittedAccountId`: a subsequent sign-in by a different account must reload!
        this._hadPrivateSession = false;
        this.clearPrivateSlotCaches();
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
      this.disposeAgent();
      // Preserve editable selections only across a transient outage of the
      // same web view. Pending operations always end with the old connection.
      const retained = !revokedOrPaused && !!next.webView && next.webView.viewKey === this._lastViewKey;
      const reason: NimiScopeChangeReason =
        nextScope !== null
          ? 'connected'
          : revokedOrPaused
            ? 'revoked'
            : next.identity.status === 'signed-out'
              ? 'signed-out'
              : this._manualDisconnect
                ? 'manual-disconnect'
                : retained
                  ? 'transient-disconnect'
                  : 'session-changed';
      if (!retained || (nextScope && !nextScope.features.modelSettings)) {
        this.clearModelData();
      } else {
        this._slotCacheEpoch += 1;
        // Retain editable values, never the previous connection's readiness.
        for (const [id, { config, revision }] of this._slotSnapshots) {
          this._slotSnapshots.set(id, { config, revision });
        }
        for (const [id, slot] of this._slotStates) {
          if (slot.ready) this._slotStates.set(id, Object.freeze({ ...slot, ready: false }));
        }
        this._slotReads.clear();
        this._inflightSlotReads.clear();
        this._slotReadFailed.clear();
        this._candidateLoads.clear();
      }
      if (this._lastScope && this._centerTarget?.section === 'agents') this._centerTarget = { section: 'agents' };
      this._drawerSeeding = false;
      this._drawerSaving = false;
      this._drawerLoading = false;
      this._lastScope = nextScope;
      this._lastViewKey = nextViewKey;
      if (nextScope?.features.modelSettings) {
        void this.refreshSlots();
      }
      this.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          bubbles: true,
          composed: true,
          detail: { scope: nextScope, viewKey: nextViewKey, retained, reason },
        }),
      );
      if (reason === 'manual-disconnect') {
        this.dispatchEvent(
          new CustomEvent('nimi:disconnected', {
            bubbles: true,
            composed: true,
            detail: { manual: true, retained: false },
          }),
        );
      }
    }

    this.syncSlotChannel();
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

  private isSessionRevokedLocked(): boolean {
    const { pendingRevocation, issue } = this._snapshot;
    return (
      pendingRevocation
      || this._unexpectedSessionLoss
      || this._revocationLock
      || REVOCATION_REASON_CODES.has(issue?.reasonCode ?? '')
    );
  }

  private isLightDomBlocked(): boolean {
    const mode = this.getAccessMode();
    const { identity, runtime, webView } = this._snapshot;
    if (this.isSessionRevokedLocked()) return true;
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
      return mode === 'auth-required';
    }
    if (mode === 'guest-preview') {
      return false;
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
    if (this._agentHost) this._agentHost.dataset.nimiScheme = tone;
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
          if (this._agentHost) this._agentHost.lang = nextLocale;
          this._agentMount?.setLanguage(nextLocale);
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

    if (win) {
      this._onWindowResize = () => this.updateDockLayoutSheet();
      win.addEventListener('resize', this._onWindowResize);
    }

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
    const win = this.ownerDocument.defaultView;
    if (win && this._onWindowResize) {
      win.removeEventListener('resize', this._onWindowResize);
    }
    this._onWindowResize = null;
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

    const topPx = this.computeClampedDockTop(height);
    if (this._dockSnapTargetLeftPx !== null) {
      this.sheets.updateDockLayout({
        topPx,
        leftPx: this._dockSnapTargetLeftPx,
        rightPx: null,
        bottomPx: null,
      });
      return;
    }
    this.sheets.updateDockLayout({
      topPx,
      leftPx: this._dockSide === 'left' ? DOCK_EDGE_MARGIN_PX : null,
      rightPx: this._dockSide === 'right' ? DOCK_EDGE_MARGIN_PX : null,
      bottomPx: null,
    });
  }

  private getDeclaredSlots(): readonly NimiDeclaredAiSlot[] {
    if (this._declaredSlotsOverride) {
      return this._declaredSlotsOverride;
    }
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
    const snapshot = this._slotSnapshots.get(this.resolveRecordSlotId(slot));
    const intents = snapshot?.config?.capabilities ?? [];
    const selections = snapshot?.effectiveSelections ?? [];
    const intent = intents.find((entry) => entry.capabilityContract === slot.capabilityContract);
    if (!snapshot?.config || (slot.capabilityContract === 'audio.synthesize' && (!intent || snapshot.saved))) {
      this._slotPresetVoices.delete(slot.slotId);
    }
    const selection = selections.find((entry) => entry.capabilityContract === slot.capabilityContract);
    const voices = this._slotPresetVoices.get(slot.slotId) ?? [];
    const next = mapSelectionToSlotState(slot, intent, selection, voices);
    // A batch waiting for other slots can still emit this change after an
    // identical single-slot refresh, but must not emit a superseded state.
    const changed = hasSlotStateChanged(previous, next);
    const state = changed ? next : previous;
    this._slotStates.set(slot.slotId, state);
    if (
      this._centerPromptKind === 'slot'
      && this._centerPrompt
      && (!this._centerPrompt.slotId || this._centerPrompt.slotId === slot.slotId)
      && classifySlotPosture(state) === 'ready'
    ) {
      this._centerPrompt = null;
      this._centerPromptKind = null;
    }
    return { state, changed };
  }

  private async loadDrawerData(models: HTMLElement): Promise<void> {
    const slotId = models.dataset.slotId!;
    const capturedScope = this.scope;
    const capturedEpoch = this._slotCacheEpoch;
    // A new visit must not offer actions bound to a previous Connector list.
    this._slotCandidates.delete(slotId);
    this._drawerLoading = true;
    this.render();
    try {
      await this.refreshSlotInternal(slotId);
      if (!models.isConnected || this.scope !== capturedScope || this._slotCacheEpoch !== capturedEpoch) return;
      const slot = this.getDeclaredSlots().find((entry) => entry.slotId === slotId);
      if (slot) {
        await this.loadCandidatesForSlot(slot, capturedScope, capturedEpoch);
      }
    } finally {
      if (models.isConnected && this.scope === capturedScope && this._slotCacheEpoch === capturedEpoch) {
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
    const client = capturedScope?.features.modelSettings ? capturedScope.client : undefined;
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
    const reuseOtherConnections = refreshRef && cached?.search === search;
    const truncated = new Set(reuseOtherConnections ? cached.truncated : []);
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
        applyIntent: (targetSlot, current) => ({
          ...createNimiLocalAIConfigCapabilityIntent({
            capabilityContract: targetSlot.capabilityContract,
            requiredFeatures: [...(targetSlot.requiredFeatures ?? [])],
          }),
          ...(current?.defaults ? { defaults: current.defaults } : {}),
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
                applyIntent: (targetSlot, current) => ({
                  ...createNimiExternalAIConfigCapabilityIntent({
                    capabilityContract: targetSlot.capabilityContract,
                    executorRef: exec.executorRef,
                    targetRef: target.targetRef,
                    requiredFeatures: [...(targetSlot.requiredFeatures ?? [])],
                  }),
                  ...(current?.defaults ? { defaults: current.defaults } : {}),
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
        if (reuseOtherConnections && connectorRef !== refreshRef) {
          options.push(...cachedOptions.filter((item) => item.cloudTarget?.connectorRef === connectorRef));
          continue;
        }
        try {
          const result = await client.aiConfig.listOptions({
            kind: 'cloud-targets', capabilityContract: slot.capabilityContract, connectorRef,
            ...(search ? { search } : {}),
            ...(connectorRef === refreshRef ? { refreshLive: true } : {}),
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
    if (this._candidateLoads.get(slot.slotId) !== request) return;
    this._slotCandidates.set(slot.slotId, { options, connectors, truncated, search, cloudError });
  }

  private render(): void {
    if (!this.isConnected) return;
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const blocked = this.isLightDomBlocked();
    this.applySiblingLightDomInert(blocked);
    const runtime = this._snapshot.runtime;
    const pcName = this._tunnelStatus?.pcDisplayName || runtime.displayName || copy.defaultPcName;
    const scope = this.scope;

    if (blocked || this.hasAttribute('hide-handle')) {
      this.removeDock();
    } else {
      let dock = this.container.querySelector<HTMLElement>('.floating-dock');
      if (!dock) {
        dock = this.renderFloatingDock();
        this.container.prepend(dock);
      }
      this.updateFloatingDock(dock, pcName);
      this.updateDockLayoutSheet();
    }

    this.container.querySelector('.recovery-bar')?.remove();
    if (!blocked && this._snapshot.identity.status === 'signed-in' && this._snapshot.webView && !scope) {
      const message = runtime.status === 'recovering' ? copy.reconnectingBanner(pcName) : copy.disconnectedDraftBanner(pcName);
      this.container.append(this.renderRecoveryBar(message, true));
    }

    let dialog = this.container.querySelector<HTMLDialogElement>('dialog.center');
    if (!blocked && !this._centerTarget) {
      this.disposeAgent();
      dialog?.close();
      dialog?.remove();
      return;
    }

    const appName = this.appPresentation.displayName || copy.defaultAppName;
    const hasModels = this.hasModelSection();
    const hasAgents = this.hasAgentSection();
    const hasOverview = this.hasOverviewSection(hasModels, hasAgents);
    const target = this._centerTarget;
    const rawRequested = target?.section ?? this.defaultCenterSection();
    const requested = rawRequested === 'overview' && !hasOverview
      ? (hasModels ? 'models' : hasAgents ? 'agents' : 'account')
      : rawRequested;
    const suspended = !blocked && !scope && !!this._snapshot.webView && target?.section !== 'account'
      && dialog?.dataset.section === 'models';
    const section = suspended ? 'models' : blocked || !scope ? 'account'
      : requested === 'models' && !hasModels || requested === 'agents' && !hasAgents ? 'unavailable' : requested;
    const isFullAgent = section === 'agents' && !!scope?.features.agentManagement && !!scope.features.localAgents;
    const agentHandle = target?.section === 'agents' ? target.agentHandle : undefined;
    // Offer the resolved route to an in-place manager before touching the dialog.
    // This also covers a pending destination restored after sign-in.
    if (isFullAgent && !this._agentHost) {
      const open = new CustomEvent('nimi:open-agent-center', { cancelable: true, detail: { agentHandle } });
      if (!this.dispatchEvent(open)) {
        this.dismissCenter();
        return;
      }
    }

    if (blocked) {
      this._headerPopover = 'none';
      this._pendingConfirm = null;
    }

    const entering = !dialog?.open || dialog.dataset.section !== section || dialog.dataset.locked !== String(blocked);
    const viaKeyboard = entering && this.captureFocusTarget().deep?.matches('button:focus-visible, a:focus-visible');
    if (!dialog) {
      // Changes made on another origin cannot reach the App's slot channel.
      // The models drawer already reads its active slot on entry.
      const loadingInitialSlots = !this._slotSnapshots.size && this._inflightSlotReads.size > 0;
      if (section === 'overview' && !loadingInitialSlots) void this.refreshSlots();
      dialog = createEl(doc, 'dialog', 'center');
      dialog.setAttribute('aria-label', copy.centerTitle);
      // Keep host-level shortcuts outside the active modal, without
      // canceling native Escape or stealing it from an inner control.
      dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (this._pendingConfirm) {
          event.preventDefault();
          this._pendingConfirm = null;
          this.render();
          return;
        }
        if (this._headerPopover !== 'none') {
          event.preventDefault();
          const prev = this._headerPopover;
          this._headerPopover = 'none';
          this.render();
          dialog?.querySelector<HTMLElement>(prev === 'connection' ? '.center-conn-btn' : '.center-access-btn')?.focus();
        }
      });
      dialog.addEventListener('cancel', (event) => {
        if (event.target !== dialog) return;
        event.preventDefault();
        if (this._pendingConfirm) {
          this._pendingConfirm = null;
          this.render();
          return;
        }
        if (this._headerPopover !== 'none') {
          this._headerPopover = 'none';
          this.render();
          return;
        }
        this.closeCenter();
      });
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) {
          this.closeCenter();
          return;
        }
        if (this._headerPopover !== 'none' && event.target instanceof Element) {
          if (!event.target.closest('.center-conn-wrap, .center-access-wrap')) {
            this._headerPopover = 'none';
            this.render();
          }
        }
      });
      dialog.addEventListener('close', () => {
        // A platform back request can be non-cancelable. Keep a required
        // gate or pending unsaved-edit decision in the modal layer.
        if (dialog?.isConnected && !dialog.open && (this._centerTarget || this.isLightDomBlocked())) dialog.showModal();
      });
      const panel = createEl(doc, 'div', 'center-panel');
      panel.tabIndex = -1;
      const handle = createEl(doc, 'button', 'center-grip');
      handle.type = 'button';
      handle.append(centerIcon(doc, 'chevron'));
      handle.addEventListener('click', () => this.closeCenter());
      panel.append(
        handle,
        createEl(doc, 'header', 'center-header'),
        createEl(doc, 'div', 'center-content'),
        createEl(doc, 'footer', 'center-footer'),
      );
      dialog.append(panel);
      this.container.append(dialog);
    }

    const panel = dialog.querySelector<HTMLElement>('.center-panel')!;
    const content = panel.querySelector<HTMLElement>('.center-content')!;
    const grip = panel.querySelector<HTMLButtonElement>('.center-grip')!;
    dialog.dataset.section = section;
    dialog.dataset.locked = String(blocked);
    dialog.dataset.wide = String(isFullAgent);
    dialog.dataset.side = this.hasAttribute('hide-handle') ? 'right' : this._dockSide;
    dialog.dataset.shellPart = blocked ? 'gate-backdrop' : 'center';
    dialog.setAttribute('closedby', blocked ? 'none' : 'closerequest');
    grip.hidden = blocked;
    grip.setAttribute('aria-label', copy.close);

    const attentionCount = this.countAttentionItems(hasModels);
    const header = panel.querySelector<HTMLElement>('.center-header')!;
    header.hidden = blocked;
    if (!blocked) {
      const next = this.centerHeader(appName, pcName, section, hasOverview, hasModels, hasAgents, attentionCount);
      if (!header.isEqualNode(next)) header.replaceWith(next);
    }

    const footer = panel.querySelector<HTMLElement>('.center-footer')!;
    const showFooter = !blocked && this._snapshot.identity.status === 'signed-in';
    footer.hidden = !showFooter;
    if (showFooter) {
      const nextFooter = this.centerFooter(appName, pcName);
      if (!footer.isEqualNode(nextFooter)) footer.replaceWith(nextFooter);
    }

    panel.querySelector('.center-toast')?.remove();
    if (!blocked && this._toastMessage) {
      const toast = createEl(doc, 'div', 'center-toast');
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      toast.append(createEl(doc, 'div', 'center-toast-pill', this._toastMessage));
      panel.append(toast);
    }

    panel.querySelector('.center-confirm-scrim')?.remove();
    if (!blocked && this._pendingConfirm) {
      panel.append(this.renderConfirmOverlay(appName, pcName, this._pendingConfirm));
    }

    if (section !== 'agents') this.disposeAgent();

    content.inert = suspended;
    if (suspended) return;
    let pendingModelLoad: HTMLElement | null = null;
    let pendingPartnerHost: HTMLElement | null = null;
    if (section === 'models') {
      const current = content.querySelector<HTMLElement>('.center-models');
      const models = this.renderModels(current);
      if (current !== models) {
        content.replaceChildren(models);
        pendingModelLoad = models;
      }
    } else if (section === 'agents' && scope) {
      if (!this._agentHost) {
        const host = createEl(doc, 'div', 'center-agents');
        this._agentHost = host;
        host.dataset.nimiScheme = this.resolvedTone;
        host.dataset.nimiDensity = 'compact';
        host.lang = this._locale;
        content.replaceChildren(host);
        pendingPartnerHost = host;
      }
    } else if (section === 'overview' && hasOverview && !blocked && scope && this._snapshot.identity.status === 'signed-in') {
      const current = content.querySelector<HTMLElement>('.center-overview');
      const overview = this.renderOverview(current, appName, pcName, hasModels, hasAgents);
      if (current !== overview) content.replaceChildren(overview);
    } else {
      const card = section === 'unavailable'
        ? createEl(doc, 'p', 'status-banner', copy.sectionUnavailable)
        : !blocked && scope && this._snapshot.identity.status === 'signed-in'
          ? this.connectedAccount(hasAgents && !hasModels, pcName, true)
          : this.renderAccountCard(appName, pcName, blocked);
      if (!content.firstElementChild?.isEqualNode(card)) content.replaceChildren(card);
    }

    if (entering && dialog.isConnected) {
      content.scrollTop = 0;
      if (!dialog.open) dialog.showModal();
      const focus = section === 'models' && viaKeyboard
        ? content.querySelector<HTMLElement>('.search-input')
        : blocked ? content.querySelector<HTMLElement>('button:enabled, a[href]') : null;
      (focus ?? panel).focus({ preventScroll: true });
    }

    if (pendingModelLoad) {
      void this.loadDrawerData(pendingModelLoad);
    } else if (pendingPartnerHost && scope) {
      void this.showPartners(pendingPartnerHost, scope, agentHandle);
    }
  }

  private homeConnectionsAction(): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    if (this._openConnectionsFailed) {
      const notice = createEl(doc, 'p', 'subtitle', copy.openConnectionsFailed);
      notice.setAttribute('role', 'alert');
      return notice;
    }
    const popover = this._headerPopover;
    const button = createEl(doc, 'button', popover === 'connection' ? 'center-conn-action' : 'summary-action');
    button.type = 'button';
    if (popover === 'connection') button.append(centerIcon(doc, 'shield'));
    button.append(copy.manageConnectionsInHome, centerIcon(doc, 'external'));
    button.addEventListener('click', async () => {
      button.disabled = true;
      const result = await openDesktopIntent({ intent: { kind: 'open-connections' } }).catch(() => null);
      if (this._headerPopover !== popover) return;
      if (result?.status === 'accepted') this._headerPopover = 'none';
      else this._openConnectionsFailed = true;
      this.render();
    });
    return button;
  }

  private centerHeader(
    appName: string,
    pcName: string,
    section: string,
    hasOverview: boolean,
    hasModels: boolean,
    hasAgents: boolean,
    attentionCount: number,
  ): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const header = createEl(doc, 'header', 'center-header');
    const row = createEl(doc, 'div', 'center-header-row');
    const identity = this._snapshot.identity;
    const status = this._snapshot.runtime.status;
    const isDesktop = this._session?.account.kind === 'home-managed';
    const homeTitle = isDesktop ? copy.openNimiHomeDesktop : copy.openNimiHome;

    // 1. Left: Nimi Home brand mark link/button
    const homeUrl = !isDesktop ? this.getOfficialUrl('/account') : undefined;
    if (homeUrl) {
      const homeLink = createEl(doc, 'a', 'center-home-btn');
      homeLink.href = homeUrl;
      homeLink.target = '_blank';
      homeLink.rel = 'noreferrer';
      homeLink.title = homeTitle;
      homeLink.setAttribute('aria-label', homeTitle);
      homeLink.append(createNimiBrandSvg(doc, 'center-logo', 'nimi-center-logo'));
      row.append(homeLink);
    } else {
      const homeBtn = createEl(doc, 'button', 'center-home-btn');
      homeBtn.type = 'button';
      homeBtn.title = homeTitle;
      homeBtn.setAttribute('aria-label', homeTitle);
      homeBtn.append(createNimiBrandSvg(doc, 'center-logo', 'nimi-center-logo'));
      homeBtn.addEventListener('click', () => {
        this._headerPopover = 'none';
        this.triggerOpenAccountOwner();
      });
      row.append(homeBtn);
    }

    // 2. Center: Single-row task tabs (or quiet title when no task tabs apply)
    const center = createEl(doc, 'div', 'center-head-center');
    const signedInConnected = identity.status === 'signed-in' && Boolean(this.scope);
    const tabItems: Array<{ readonly key: 'overview' | 'models' | 'agents'; readonly title: string; readonly icon: 'home' | 'models' | 'partners' }> = [];
    if (signedInConnected && hasOverview) {
      tabItems.push({ key: 'overview', title: copy.overviewHeading, icon: 'home' });
      if (hasModels) tabItems.push({ key: 'models', title: copy.aiModelsHeading, icon: 'models' });
      if (hasAgents) tabItems.push({ key: 'agents', title: copy.agentsHeading, icon: 'partners' });
    }
    if (tabItems.length > 1) {
      const tablist = createEl(doc, 'div', 'center-tabs');
      tablist.setAttribute('role', 'tablist');
      tablist.setAttribute('aria-label', copy.centerTitle);
      tabItems.forEach((item, index) => {
        const selected = section === item.key;
        const tab = createEl(doc, 'button', 'center-tab');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.dataset.section = item.key;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        tab.append(centerIcon(doc, item.icon), createEl(doc, 'span', undefined, item.title));
        if (item.key === 'overview' && attentionCount > 0) {
          const badge = createEl(doc, 'span', 'center-tab-badge', String(attentionCount));
          badge.setAttribute('aria-label', copy.overviewTabAttentionLabel(attentionCount));
          tab.append(badge);
        }
        tab.addEventListener('click', () => {
          this._headerPopover = 'none';
          this.openCenter({ section: item.key });
        });
        tab.addEventListener('keydown', (event) => {
          const last = tabItems.length - 1;
          const next =
            event.key === 'ArrowRight' ? (index + 1) % tabItems.length
              : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
                : event.key === 'Home' ? 0
                  : event.key === 'End' ? last
                    : -1;
          if (next < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          const nextItem = tabItems[next]!;
          this.openCenter({ section: nextItem.key });
          const nextBtn = this.root.querySelector<HTMLButtonElement>(`.center-tab[data-section="${nextItem.key}"]`);
          nextBtn?.focus();
        });
        tablist.append(tab);
      });
      center.append(tablist);
    } else if (signedInConnected && section === 'agents' && this._solePartnerHeader) {
      const partnerHead = createEl(doc, 'div', 'center-head-partner');
      partnerHead.setAttribute('role', 'status');
      const avatar = createEl(
        doc,
        'span',
        'center-head-partner-avatar',
        Array.from(this._solePartnerHeader.displayName)[0] ?? 'A',
      );
      avatar.setAttribute('aria-hidden', 'true');
      if (this._solePartnerHeader.avatarUrl) {
        const img = createEl(doc, 'img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.remove(), { once: true });
        img.src = this._solePartnerHeader.avatarUrl;
        avatar.append(img);
      }
      partnerHead.append(avatar, createEl(doc, 'span', 'center-head-title', this._solePartnerHeader.displayName));
      center.append(partnerHead);
    } else {
      const quietTitle = !signedInConnected
        ? copy.centerTitle
        : section === 'models'
          ? copy.aiModelsHeading
          : section === 'agents'
            ? copy.agentsHeading
            : copy.connectionAndAccessHeading;
      center.append(createEl(doc, 'span', 'center-head-title', quietTitle));
    }
    row.append(center);

    // 3. Right: Connection trigger (icon+dot when healthy; readable semantic pill when unhealthy) + divider + explicit Close (×)
    const tools = createEl(doc, 'div', 'center-head-tools');
    if (identity.status === 'signed-in') {
      const tunnelUnready = Boolean(this._tunnelStatus && this._tunnelStatus.state !== 'ready');
      const healthy = status === 'connected' && !tunnelUnready && !this._checkingConnection;
      const statusText = this._checkingConnection
        ? copy.checkingConnection
        : status === 'connecting'
          ? copy.statusConnecting
          : status === 'recovering'
            ? copy.statusReconnecting
            : status !== 'connected'
              ? copy.statusDisconnected
              : tunnelUnready
                ? copy.pcAppStoppedTitle(appName)
                : copy.statusConnected;
      const shortStatusText = this._checkingConnection
        ? copy.checkingConnection
        : status === 'connecting'
          ? copy.statusConnecting
          : status === 'recovering'
            ? copy.statusReconnecting
            : status !== 'connected'
              ? copy.statusDisconnected
              : copy.tunnelUnavailableTitle(appName);

      const connWrap = createEl(doc, 'div', 'center-conn-wrap');
      const connBtn = createEl(doc, 'button', 'center-conn-btn');
      connBtn.type = 'button';
      connBtn.dataset.healthy = String(healthy);
      connBtn.dataset.shellAction = 'connection-menu';
      connBtn.setAttribute('aria-expanded', String(this._headerPopover === 'connection'));
      connBtn.setAttribute('aria-label', copy.connectionOptionsAriaLabel(pcName, statusText));
      connBtn.title = copy.connectionOptionsAriaLabel(pcName, statusText);
      const iconWrap = createEl(doc, 'span', 'center-conn-icon-wrap');
      iconWrap.append(centerIcon(doc, 'computer'));
      if (healthy) {
        const dot = createEl(doc, 'span', 'center-conn-dot');
        dot.setAttribute('aria-hidden', 'true');
        iconWrap.append(dot);
      }
      connBtn.append(iconWrap);
      if (!healthy) {
        connBtn.append(createEl(doc, 'span', undefined, shortStatusText));
      }
      connBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this._headerPopover = this._headerPopover === 'connection' ? 'none' : 'connection';
        this._openConnectionsFailed = false;
        this.render();
      });
      connWrap.append(connBtn);

      if (this._headerPopover === 'connection') {
        const popover = createEl(doc, 'div', 'center-conn-popover');
        popover.setAttribute('role', 'group');
        popover.setAttribute('aria-label', copy.accountHeading);
        popover.dataset.shellPart = 'connection-popover';

        const meta = createEl(doc, 'div', 'center-conn-meta');
        const metaRow = createEl(doc, 'div', 'center-conn-meta-row');
        metaRow.append(createEl(doc, 'strong', undefined, pcName));
        const stSpan = createEl(doc, 'span', 'center-conn-status', statusText);
        stSpan.dataset.healthy = String(healthy);
        const dot = createEl(doc, 'span', 'status-dot');
        dot.dataset.status = healthy ? 'connected' : status === 'connected' ? 'recovering' : status;
        dot.setAttribute('aria-hidden', 'true');
        stSpan.prepend(dot);
        metaRow.append(stSpan);
        meta.append(metaRow, createEl(doc, 'small', undefined, isDesktop ? copy.localHostConnectionNote : copy.remoteHostConnectionNote));
        popover.append(meta);

        // Carrier-truthful actions
        if (isDesktop) {
          popover.append(this.homeConnectionsAction());
        } else {
          const deviceUrl = this.getOfficialUrl('/account/runtime');
          if (deviceUrl) {
            const link = createEl(doc, 'a', 'center-conn-action');
            link.href = deviceUrl;
            link.target = '_blank';
            link.rel = 'noreferrer';
            link.append(centerIcon(doc, 'computer'), copy.viewDeviceStatus, centerIcon(doc, 'external'));
            popover.append(link);
          }
        }

        const checkBtn = createEl(doc, 'button', 'center-conn-action');
        checkBtn.type = 'button';
        checkBtn.disabled = this._checkingConnection || this._snapshot.busy !== 'none';
        checkBtn.append(centerIcon(doc, 'refresh'), status === 'connected' ? copy.checkConnection : copy.connectPcCta);
        checkBtn.addEventListener('click', () => {
          this._headerPopover = 'none';
          if (status === 'connected') {
            this._checkingConnection = true;
            this.render();
            void this._session?.recheck().finally(() => {
              this._checkingConnection = false;
              if (this._snapshot.runtime.status === 'connected') {
                this.flashToast(copy.connectionHealthyNotice);
              } else {
                this.render();
              }
            });
          } else {
            this.render();
            this.triggerConnect();
          }
        });
        popover.append(checkBtn);

        // Remote carriers only: Disconnect this App (with confirmation)
        if (!isDesktop && status === 'connected') {
          const discBtn = createEl(doc, 'button', 'center-conn-action');
          discBtn.type = 'button';
          discBtn.dataset.tone = 'danger';
          discBtn.dataset.shellAction = 'connection';
          discBtn.append(centerIcon(doc, 'disconnect'), copy.disconnectThisApp);
          discBtn.addEventListener('click', () => {
            this._headerPopover = 'none';
            this._pendingConfirm = 'disconnect';
            this.render();
          });
          popover.append(discBtn);
        }

        connWrap.append(popover);
      }

      tools.append(connWrap, createEl(doc, 'span', 'center-head-divider'));
    }

    const close = createEl(doc, 'button', 'center-close');
    close.append(centerIcon(doc, 'close'));
    close.type = 'button';
    close.setAttribute('aria-label', copy.close);
    close.title = copy.close;
    close.addEventListener('click', () => this.closeCenter());
    tools.append(close);

    row.append(tools);
    header.append(row);
    return header;
  }

  private centerFooter(appName: string, pcName: string): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const footer = createEl(doc, 'footer', 'center-footer');
    footer.dataset.shellPart = 'center-footer';
    const identity = this._snapshot.identity;
    const displayName = identity.status === 'signed-in' ? identity.user?.displayName || copy.signedInLabel : copy.signedInLabel;
    const isDesktop = this._session?.account.kind === 'home-managed';

    const left = createEl(doc, 'div', 'center-footer-left');
    const userChip = createEl(doc, 'div', 'center-user-chip');
    const initial = createEl(doc, 'span', 'center-user-initial', Array.from(displayName)[0] ?? 'N');
    initial.setAttribute('aria-hidden', 'true');
    userChip.append(initial, createEl(doc, 'strong', undefined, displayName));
    left.append(userChip);

    // Truthful App Access & Trust Scope Popover (strictly derived from scope.features + bootstrap)
    const accessWrap = createEl(doc, 'div', 'center-access-wrap');
    const accessBtn = createEl(doc, 'button', 'center-access-btn');
    accessBtn.type = 'button';
    accessBtn.dataset.shellAction = 'access-scope';
    accessBtn.setAttribute('aria-expanded', String(this._headerPopover === 'access'));
    accessBtn.append(centerIcon(doc, 'shield'), createEl(doc, 'span', undefined, copy.accessScopeLabel));
    accessBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this._headerPopover = this._headerPopover === 'access' ? 'none' : 'access';
      this._openConnectionsFailed = false;
      this.render();
    });
    accessWrap.append(accessBtn);

    if (this._headerPopover === 'access') {
      const popover = createEl(doc, 'div', 'center-access-popover');
      popover.setAttribute('role', 'group');
      popover.setAttribute('aria-label', copy.accessScopeTitle(appName));
      popover.dataset.shellPart = 'access-popover';

      const head = createEl(doc, 'div', 'center-access-head');
      head.append(
        createEl(doc, 'strong', undefined, copy.accessScopeTitle(appName)),
        createEl(doc, 'small', undefined, `${pcName} · ${isDesktop ? copy.localHostConnectionNote : copy.remoteHostConnectionNote}`),
      );
      popover.append(head);

      const list = createEl(doc, 'ul', 'center-access-list');
      const items = this.collectActiveAccessItems();
      for (const [title, desc] of items) {
        const li = createEl(doc, 'li');
        const box = createEl(doc, 'div');
        box.append(createEl(doc, 'strong', undefined, title), createEl(doc, 'small', undefined, desc));
        li.append(centerIcon(doc, 'check'), box);
        list.append(li);
      }
      popover.append(list);

      const pledge = createEl(doc, 'div', 'center-access-pledge');
      pledge.append(centerIcon(doc, 'shield'), createEl(doc, 'span', undefined, copy.accessScopePledge));
      popover.append(pledge);

      const links = createEl(doc, 'div', 'center-access-links');
      if (isDesktop) {
        links.append(this.homeConnectionsAction());
      } else {
        const runtimeUrl = this.getOfficialUrl('/account/runtime');
        if (runtimeUrl) {
          const link = createEl(doc, 'a');
          link.href = runtimeUrl;
          link.target = '_blank';
          link.rel = 'noreferrer';
          link.append(copy.manageConnectionsInHome, centerIcon(doc, 'external'));
          links.append(link);
        }
      }
      const introUrl = this._bootstrap.introductionUrl
        ? safeExternalUrl(this._bootstrap.officialWebBaseUrl, this._bootstrap.introductionUrl)
        : undefined;
      if (introUrl) {
        const about = createEl(doc, 'a');
        about.href = introUrl;
        about.target = '_blank';
        about.rel = 'noreferrer';
        about.append(copy.aboutApp, centerIcon(doc, 'external'));
        links.append(about);
      }
      if (links.childNodes.length > 0) popover.append(links);
      accessWrap.append(popover);
    }

    left.append(accessWrap);

    const right = createEl(doc, 'div', 'center-footer-right');
    if (isDesktop) {
      right.append(createEl(doc, 'span', 'center-account-role', copy.currentAccountRole));
    } else {
      const signOutBtn = createEl(doc, 'button', 'center-signout-btn', copy.signOut);
      signOutBtn.type = 'button';
      signOutBtn.dataset.shellAction = 'footer-sign-out';
      signOutBtn.disabled = this._snapshot.busy !== 'none';
      signOutBtn.addEventListener('click', () => {
        this._headerPopover = 'none';
        this._pendingConfirm = 'sign-out';
        this.render();
      });
      right.append(signOutBtn);
    }

    const mobileBack = createEl(doc, 'button', 'center-mobile-return');
    mobileBack.type = 'button';
    mobileBack.append(centerIcon(doc, 'arrowLeft'), copy.backToApp);
    mobileBack.addEventListener('click', () => this.closeCenter());
    right.append(mobileBack);

    footer.append(left, right);
    return footer;
  }

  private collectActiveAccessItems(): Array<readonly [string, string]> {
    const copy = getShellCopy(this._locale);
    const items: Array<readonly [string, string]> = [];
    const features = this.scope?.features;
    if (features?.modelSettings) {
      items.push([copy.accessScopeModelsTitle, copy.accessScopeModelsDesc]);
    }
    if (features?.agentManagement) {
      items.push([copy.accessScopeAgentsManageTitle, copy.accessScopeAgentsManageDesc]);
    } else if (features?.localAgents) {
      items.push([copy.accessScopeAgentsViewTitle, copy.accessScopeAgentsViewDesc]);
    }
    if (this._tunnelStatus || this.hasDeclaredTunnelRoutes()) {
      items.push([copy.accessScopeTunnelTitle, copy.accessScopeTunnelDesc]);
    }
    items.push([copy.accessScopeStorageTitle, copy.accessScopeStorageDesc]);
    return items;
  }

  private computeOverviewPostures(largeCatalog: boolean): Array<{
    readonly slot: NimiDeclaredAiSlot;
    readonly state: NimiShellSlotState | undefined;
    readonly posture: SlotTriState;
  }> {
    const slots = this.getDeclaredSlots();
    const raw = slots.map((slot, index) => ({
      slot,
      index,
      state: this.getSlotState(slot.slotId) ?? undefined,
      posture: classifySlotPosture(this.getSlotState(slot.slotId) ?? undefined),
    }));
    if (largeCatalog) {
      const rank = (posture: SlotTriState) => (posture === 'blocked' ? 0 : posture === 'ready' ? 1 : 2);
      raw.sort((left, right) => (rank(left.posture) - rank(right.posture)) || (left.index - right.index));
    }
    return raw.map(({ slot, state, posture }) => ({ slot, state, posture }));
  }

  private populateOverviewSlotList(
    list: HTMLElement,
    postures: ReadonlyArray<{
      readonly slot: NimiDeclaredAiSlot;
      readonly state: NimiShellSlotState | undefined;
      readonly posture: SlotTriState;
    }>,
    largeCatalog: boolean,
  ): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const query = largeCatalog ? this._overviewSearch.trim().toLowerCase() : '';
    const filtered = query
      ? postures.filter(({ slot, state }) =>
        [
          slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract),
          slot.capabilityContract,
          slot.slotId,
          state?.modelName ?? '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(query))
      : postures;
    const rows: HTMLElement[] = [];
    if (filtered.length === 0 && query) {
      rows.push(createEl(doc, 'p', 'overview-slot-empty', copy.noCapabilityMatches));
    } else {
      for (const { slot, state, posture } of filtered) {
        const rowBtn = createEl(doc, 'button', 'overview-slot-row');
        rowBtn.type = 'button';
        rowBtn.dataset.slotId = slot.slotId;
        const info = createEl(doc, 'div', 'overview-slot-info');
        const labelText = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
        const titleRow = createEl(doc, 'span', 'overview-slot-title', labelText);
        if (isSlotLocalOnly(slot)) {
          const localTag = createEl(doc, 'span', 'badge', copy.localOnlyBadge);
          localTag.dataset.source = 'local';
          titleRow.append(localTag);
        }
        const subParts: string[] = [];
        if (posture === 'unset') {
          subParts.push(copy.unconfigured);
        } else {
          if (state && state.source !== 'unset') subParts.push(copy.sourceLabels[state.source]);
          subParts.push(state?.modelName || copy.currentMachineLocalOption);
          if (state?.verificationState) {
            subParts.push(state.verificationState === 'verified' ? copy.verifiedLabel : copy.unverifiedLabel);
          }
        }
        if (largeCatalog && slot.capabilityContract && labelText !== slot.capabilityContract) {
          subParts.push(slot.capabilityContract);
        }
        info.append(titleRow, createEl(doc, 'span', 'overview-slot-sub', subParts.join(' · ')));
        const pill = createEl(
          doc,
          'span',
          'posture-pill',
          posture === 'ready' ? copy.slotPostureReady : posture === 'blocked' ? copy.slotPostureBlocked : copy.slotPostureUnset,
        );
        pill.dataset.posture = posture;
        rowBtn.append(info, pill, centerIcon(doc, 'chevron'));
        rowBtn.addEventListener('click', () => this.openCenter({ section: 'models', slotId: slot.slotId }));
        rows.push(rowBtn);
      }
    }
    list.replaceChildren(...rows);
  }

  private buildOverviewSectionHead(slots: readonly NimiDeclaredAiSlot[], readyCount: number): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const sectionHead = createEl(doc, 'div', 'overview-section-head');
    const heading = createEl(doc, 'h3');
    heading.append(copy.aiModelsHeading, createEl(doc, 'span', 'overview-count', `${readyCount}/${slots.length}`));
    sectionHead.append(heading);
    if (this.scope?.client?.aiConfig?.seedFromAccountDefault
      && slots.some((item) => this._slotSnapshots.get(this.resolveRecordSlotId(item))?.config === null)) {
      const seedBtn = createEl(doc, 'button', 'summary-action');
      seedBtn.type = 'button';
      seedBtn.dataset.shellAction = 'seed-account-default';
      seedBtn.disabled = this._drawerSaving || this._drawerSeeding;
      seedBtn.append(centerIcon(doc, 'sparkles'), this._drawerSeeding ? copy.applyingAccountDefaults : copy.applyAccountDefaultsCta);
      seedBtn.addEventListener('click', () => { void this.seedSlotsFromAccountDefault(); });
      sectionHead.append(seedBtn);
    }
    return sectionHead;
  }

  private buildOverviewBlockedCard(
    blockedEntries: ReadonlyArray<{ readonly slot: NimiDeclaredAiSlot }>,
  ): HTMLElement | null {
    if (blockedEntries.length === 0) return null;
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const firstBlocked = blockedEntries[0]!;
    const blockedCard = createEl(doc, 'div', 'overview-blocked-card');
    const banner = createEl(doc, 'div', 'status-banner');
    banner.dataset.tone = 'danger';
    banner.setAttribute('role', 'status');
    const bannerText = createEl(doc, 'div');
    bannerText.append(
      createEl(doc, 'strong', undefined, copy.overviewSlotBlockedTitle(firstBlocked.slot.label || modelConfigCapabilityFallbackLabel(firstBlocked.slot.capabilityContract))),
      createEl(doc, 'p', 'subtitle', copy.overviewSlotBlockedBody),
    );
    banner.append(centerIcon(doc, 'alert'), bannerText);
    blockedCard.append(banner);
    const actionsRow = createEl(doc, 'div', 'actions-row');
    const fixBtn = createEl(doc, 'button', 'btn btn-primary btn-inline btn-sm', copy.changeModelCta);
    fixBtn.type = 'button';
    fixBtn.addEventListener('click', () => this.openCenter({ section: 'models', slotId: firstBlocked.slot.slotId }));
    actionsRow.append(fixBtn);
    blockedCard.append(actionsRow);
    return blockedCard;
  }

  private renderOverview(
    existing: HTMLElement | null,
    appName: string,
    pcName: string,
    hasModels: boolean,
    hasAgents: boolean,
  ): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const slots = hasModels ? this.getDeclaredSlots() : [];
    const largeCatalog = slots.length > 6;
    const postures = hasModels ? this.computeOverviewPostures(largeCatalog) : [];
    const readyCount = postures.filter((entry) => entry.posture === 'ready').length;
    const unsetEntries = postures.filter((entry) => entry.posture === 'unset');
    const requiredUnsetEntries = unsetEntries.filter((entry) => entry.slot.required !== false);
    const blockedEntries = postures.filter((entry) => entry.posture === 'blocked');

    const computeOverallPill = () => {
      const overallPosture: SlotTriState =
        blockedEntries.length > 0
          ? 'blocked'
          : requiredUnsetEntries.length > 0
            ? 'unset'
            : unsetEntries.length === 0 || readyCount > 0
              ? 'ready'
              : 'unset';
      const overallText =
        blockedEntries.length > 0
          ? copy.overviewBlockedCount(blockedEntries.length)
          : requiredUnsetEntries.length > 0
            ? copy.overviewPendingCount(requiredUnsetEntries.length)
            : unsetEntries.length === 0
              ? copy.overviewAllReady
              : readyCount > 0
                ? copy.overviewConfiguredCount(readyCount, slots.length)
                : copy.slotPostureUnset;
      const pill = createEl(doc, 'span', 'posture-pill', overallText);
      pill.dataset.posture = overallPosture;
      return pill;
    };

    if (
      largeCatalog
      && existing
      && existing.dataset.largeCatalog === 'true'
      && existing.lang === this._locale
      && existing.dataset.hasAgents === String(hasAgents)
    ) {
      const nextPill = computeOverallPill();
      const prevPill = existing.querySelector('.overview-app-head .posture-pill');
      if (prevPill && !prevPill.isEqualNode(nextPill)) prevPill.replaceWith(nextPill);
      const nextHead = this.buildOverviewSectionHead(slots, readyCount);
      const prevHead = existing.querySelector('.overview-section-head');
      if (prevHead && !prevHead.isEqualNode(nextHead)) prevHead.replaceWith(nextHead);
      const blockedWrap = existing.querySelector<HTMLElement>('.overview-blocked-slot');
      if (blockedWrap) {
        const nextBlocked = this.buildOverviewBlockedCard(blockedEntries);
        if (!nextBlocked) blockedWrap.replaceChildren();
        else if (!blockedWrap.firstElementChild?.isEqualNode(nextBlocked)) blockedWrap.replaceChildren(nextBlocked);
      }
      const list = existing.querySelector<HTMLElement>('.overview-slot-list');
      if (list) this.populateOverviewSlotList(list, postures, true);
      return existing;
    }

    const root = createEl(doc, 'section', 'center-overview');
    root.dataset.shellPart = 'overview';
    root.dataset.largeCatalog = String(largeCatalog);
    root.dataset.hasAgents = String(hasAgents);
    root.lang = this._locale;
    root.setAttribute('aria-label', copy.overviewHeading);

    // App Header
    const appHead = createEl(doc, 'div', 'overview-app-head');
    if (this._bootstrap.iconUrl) {
      const img = createEl(doc, 'img', 'overview-app-icon');
      img.src = this._bootstrap.iconUrl;
      img.alt = '';
      appHead.append(img);
    } else {
      const iconBox = createEl(doc, 'span', 'overview-app-icon');
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.append(centerIcon(doc, hasModels ? 'models' : hasAgents ? 'partners' : 'computer'));
      appHead.append(iconBox);
    }
    const meta = createEl(doc, 'div', 'overview-app-meta');
    meta.append(createEl(doc, 'small', undefined, copy.currentAppLabel), createEl(doc, 'h2', undefined, appName));
    appHead.append(meta);
    if (slots.length > 0) {
      appHead.append(computeOverallPill());
    }
    root.append(appHead);

    // Block 1: Multi-Slot AI Models overview
    if (slots.length > 0) {
      root.append(this.buildOverviewSectionHead(slots, readyCount));
      const blockedWrap = createEl(doc, 'div', 'overview-blocked-slot');
      const blockedCard = this.buildOverviewBlockedCard(blockedEntries);
      if (blockedCard) blockedWrap.append(blockedCard);
      root.append(blockedWrap);

      const list = createEl(doc, 'div', 'overview-slot-list');
      if (largeCatalog) {
        const searchBox = createEl(doc, 'label', 'model-search overview-slot-search');
        const searchInput = createEl(doc, 'input', 'search-input');
        searchInput.type = 'search';
        searchInput.dataset.shellPart = 'overview-search';
        searchInput.placeholder = copy.searchCapabilitiesPlaceholder;
        searchInput.setAttribute('aria-label', copy.searchCapabilitiesPlaceholder);
        searchInput.value = this._overviewSearch;
        let composing = false;
        const applyFilter = () => {
          if (this._overviewSearch === searchInput.value) return;
          this._overviewSearch = searchInput.value;
          this.populateOverviewSlotList(list, this.computeOverviewPostures(true), true);
        };
        searchInput.addEventListener('compositionstart', () => { composing = true; });
        searchInput.addEventListener('compositionend', () => {
          composing = false;
          applyFilter();
        });
        searchInput.addEventListener('input', () => {
          if (!composing) applyFilter();
        });
        searchBox.append(centerIcon(doc, 'search'), searchInput);
        root.append(searchBox);
      }

      this.populateOverviewSlotList(list, postures, largeCatalog);
      root.append(list);
    }

    // Block 2: Local Partners quick entry (strictly on-demand; NEVER eagerly calls agents.listReferences!)
    if (hasAgents) {
      const partnerHead = createEl(doc, 'div', 'overview-section-head');
      partnerHead.append(createEl(doc, 'h3', undefined, copy.agentsHeading));
      root.append(partnerHead);
      const partnerCard = createEl(doc, 'button', 'overview-partner-card');
      partnerCard.type = 'button';
      partnerCard.dataset.section = 'agents';
      const pInfo = createEl(doc, 'div', 'overview-slot-info');
      pInfo.append(
        createEl(doc, 'span', 'overview-slot-title', copy.openPartnersCta),
        createEl(doc, 'span', 'overview-slot-sub', copy.openPartnersCardHint),
      );
      partnerCard.append(centerIcon(doc, 'partners'), pInfo, centerIcon(doc, 'chevron'));
      partnerCard.addEventListener('click', () => this.openCenter({ section: 'agents' }));
      root.append(partnerCard);
    }

    // Block 3: Zero-model, zero-partner Apps (e.g., tunnel / data-only) get direct account & connection actions
    if (!hasModels && !hasAgents) {
      root.append(this.connectedAccount(false, pcName, false));
    }

    if (this._snapshot.issue || this._tunnelStatus?.reasonCode) {
      root.append(this.renderTechnicalDetails());
    }
    return existing?.isEqualNode(root) ? existing : root;
  }

  private renderConfirmOverlay(appName: string, pcName: string, kind: 'disconnect' | 'sign-out'): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const scrim = createEl(doc, 'div', 'center-confirm-scrim');
    scrim.addEventListener('click', (event) => {
      if (event.target === scrim) {
        this._pendingConfirm = null;
        this.render();
      }
    });
    const sheet = createEl(doc, 'div', 'center-confirm-sheet');
    sheet.setAttribute('role', 'alertdialog');
    sheet.setAttribute('aria-modal', 'true');
    const title = createEl(doc, 'h2', undefined, kind === 'disconnect' ? copy.disconnectConfirmTitle : copy.signOutConfirmTitle);
    const body = createEl(
      doc,
      'p',
      undefined,
      kind === 'disconnect' ? copy.disconnectConfirmBody(appName, pcName) : copy.signOutConfirmBody(appName),
    );
    const warn = createEl(doc, 'p', 'center-confirm-warning', copy.disconnectConfirmWarning);
    const actions = createEl(doc, 'div', 'center-confirm-actions');
    const cancelBtn = createEl(doc, 'button', 'btn btn-secondary btn-inline btn-sm', copy.cancel);
    cancelBtn.type = 'button';
    cancelBtn.dataset.shellAction = 'confirm-cancel';
    cancelBtn.addEventListener('click', () => {
      this._pendingConfirm = null;
      this.render();
    });
    const confirmBtn = createEl(
      doc,
      'button',
      'btn btn-danger btn-inline btn-sm',
      kind === 'disconnect' ? copy.confirmDisconnectCta : copy.confirmSignOutCta,
    );
    confirmBtn.type = 'button';
    confirmBtn.dataset.shellAction = kind === 'disconnect' ? 'confirm-disconnect' : 'confirm-sign-out';
    confirmBtn.addEventListener('click', () => {
      this._pendingConfirm = null;
      this.render();
      if (kind === 'disconnect') this.triggerDisconnect();
      else this.triggerSignOut();
    });
    actions.append(cancelBtn, confirmBtn);
    sheet.append(title, body, warn, actions);
    scrim.append(sheet);
    return scrim;
  }

  private async showPartners(host: HTMLElement, scope: NimiAppScope, agentHandle?: NimiLocalAppAgentHandle): Promise<void> {
    const copy = getShellCopy(this._locale);
    const current = () => this._agentHost === host && !scope.signal.aborted && this.scope === scope;
    if (!scope.features.localAgents) {
      host.textContent = copy.partnersUnavailable;
      return;
    }
    host.textContent = copy.agentsLoading;
    try {
      if (scope.features.agentManagement) {
        const module = await loadAgentCenter();
        if (!current()) return;
        host.textContent = '';
        const hostDisplaysSolePartner = !this.hasOverviewSection(this.hasModelSection(), this.hasAgentSection());
        this._agentMount = module.mount(host, scope.client, {
          language: this._locale,
          initialAgentHandle: agentHandle,
          native: this._session?.account.kind === 'home-managed',
          referenceVoiceSlotId: this.referenceVoiceSlotId(this.getDeclaredSlots()),
          hostDisplaysSolePartner,
          onSolePartnerChange: hostDisplaysSolePartner
            ? (partner) => {
              if (!current()) return;
              const prev = this._solePartnerHeader;
              if (prev?.displayName === partner?.displayName && prev?.avatarUrl === partner?.avatarUrl) return;
              this._solePartnerHeader = partner;
              this.render();
            }
            : undefined,
        });
        return;
      }
      const refs = await scope.client.agents.listReferences();
      if (!current()) return;
      host.replaceChildren();
      host.setAttribute('aria-label', copy.agentsHeading);
      if (!refs.length) host.append(createEl(this.ownerDocument, 'p', 'subtitle', copy.noPartners));
      const desktop = this._session?.account.kind === 'home-managed';
      const notice = createEl(this.ownerDocument, 'p', 'subtitle', copy.partnerScope);
      const homeButton = (handle?: NimiLocalAppAgentHandle) => {
        const button = createEl(this.ownerDocument, 'button', 'btn btn-secondary btn-sm', handle ? copy.managePartner : copy.openPartnersInHome);
        button.append(centerIcon(this.ownerDocument, 'external'));
        button.type = 'button';
        button.addEventListener('click', async () => {
          button.disabled = true;
          notice.remove();
          try {
            // Obtain a Runtime-issued anchor only on explicit handoff. No turn is submitted.
            const intent = handle
              ? { kind: 'open-agent-center', conversationAnchorId: (await scope.client.conversation.open({ agentHandle: handle })).conversationAnchorId }
              : { kind: 'open-partners' };
            if (!current()) return;
            if ((await openDesktopIntent({ intent })).status === 'accepted') return;
          } catch { /* Show the manual Home route below. */ }
          finally { button.disabled = false; }
          if (current()) host.append(notice);
        });
        return button;
      };
      for (const ref of refs) {
        const row = createEl(this.ownerDocument, 'div', 'partner-row');
        const avatar = createEl(this.ownerDocument, 'span', 'partner-avatar', Array.from(ref.displayName)[0]);
        avatar.setAttribute('aria-hidden', 'true');
        if (ref.avatarUrl) {
          const img = createEl(this.ownerDocument, 'img');
          img.alt = '';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => img.remove(), { once: true });
          img.src = ref.avatarUrl;
          avatar.append(img);
        }
        row.append(avatar, createEl(this.ownerDocument, 'strong', 'partner-name', ref.displayName));
        if (ref.agentHandle === agentHandle) row.setAttribute('aria-current', 'true');
        if (desktop) row.append(homeButton(ref.agentHandle));
        host.append(row);
      }
      if (!desktop) host.append(notice);
      else if (!refs.length) host.append(homeButton());
      else host.append(createEl(this.ownerDocument, 'p', 'partner-note', copy.partnerDetails));
    } catch {
      if (!current()) return;
      const message = getShellCopy(this._locale);
      if (!scope.features.agentManagement) {
        host.textContent = message.agentReadFailed;
        return;
      }
      const doc = this.ownerDocument;
      const notice = createEl(doc, 'p', 'subtitle', message.agentLoadFailed);
      notice.setAttribute('role', 'status');
      const actions = createEl(doc, 'div', 'actions-row');
      const back = createEl(doc, 'button', 'btn btn-primary btn-inline', message.backToApp);
      back.type = 'button';
      back.addEventListener('click', () => {
        if (current()) this.closeCenter();
      });
      const reload = createEl(doc, 'button', 'btn btn-secondary btn-inline', message.reloadApp);
      reload.type = 'button';
      reload.addEventListener('click', () => {
        if (current()) doc.defaultView?.location.reload();
      });
      actions.append(back, reload);
      host.replaceChildren(notice, actions);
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

  private connectedAccount(showPartners: boolean, pcName: string, standalone: boolean): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const section = createEl(doc, 'section', 'account-settings');
    section.setAttribute('aria-label', copy.accountHeading);
    if (standalone) {
      const ambient = createEl(doc, 'div', 'overview-ambient');
      const ambientRow = createEl(doc, 'div', 'overview-ambient-row');
      const dot = createEl(doc, 'span', 'status-dot');
      dot.dataset.status = this._snapshot.runtime.status;
      dot.setAttribute('aria-hidden', 'true');
      ambientRow.append(dot, createEl(doc, 'span', undefined, `${pcName} · ${copy.statusConnected}`));
      ambient.append(ambientRow);
      section.append(ambient);
    }
    const actions = createEl(doc, 'div', 'account-actions');
    if (showPartners) {
      const partners = createEl(doc, 'button', 'account-action');
      partners.type = 'button';
      partners.dataset.section = 'agents';
      partners.append(centerIcon(doc, 'partners'), copy.agentsHeading, centerIcon(doc, 'chevron'));
      partners.addEventListener('click', () => this.openCenter({ section: 'agents' }));
      actions.append(partners);
    }
    if (this._session?.account.kind === 'home-managed') {
      const manage = createEl(doc, 'button', 'account-action');
      manage.type = 'button';
      manage.append(centerIcon(doc, 'account'), copy.manageAccountInHome, centerIcon(doc, 'external'));
      manage.addEventListener('click', () => this.triggerOpenAccountOwner());
      actions.append(manage);
    } else {
      for (const [path, title, icon] of [['/account', copy.openNimiHome, 'account'], ['/account/runtime', copy.viewDeviceStatus, 'computer']] as const) {
        const url = this.getOfficialUrl(path);
        if (!url) continue;
        const link = createEl(doc, 'a', 'account-action');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noreferrer';
        link.append(centerIcon(doc, icon), title, centerIcon(doc, 'external'));
        actions.append(link);
      }
      const disconnect = createEl(doc, 'button', 'account-action');
      disconnect.type = 'button';
      disconnect.dataset.shellAction = 'connection';
      disconnect.append(centerIcon(doc, 'disconnect'), copy.disconnect);
      disconnect.addEventListener('click', () => {
        this._headerPopover = 'none';
        this._pendingConfirm = 'disconnect';
        this.render();
      });
      actions.append(disconnect);
    }
    section.append(actions);
    if (this._snapshot.issue || this._tunnelStatus?.reasonCode) section.append(this.renderTechnicalDetails());
    return section;
  }

  private renderAccountPromptBanner(): HTMLElement | null {
    if (!this._centerPrompt || this._centerPromptKind !== 'auth') return null;
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const { identity, runtime } = this._snapshot;
    const feature = this._centerPrompt.feature?.trim() || undefined;
    const action = this._centerPrompt.action;
    const revoked = this.isSessionRevokedLocked();
    const connecting =
      identity.status === 'checking'
      || runtime.status === 'connecting'
      || runtime.status === 'recovering'
      || this._tunnelStatus?.state === 'waking';

    let message: string;
    let tone: 'info' | 'danger' = 'info';
    if (revoked) {
      tone = 'danger';
      message = feature ? copy.promptRevokedFeature(feature) : copy.promptRevokedDefault;
    } else if (connecting) {
      message = feature ? copy.promptConnectingFeature(feature) : copy.promptConnectingDefault;
    } else if (identity.status === 'signed-in') {
      if (feature) {
        message = action === 'models' ? copy.promptConnectModelFeature(feature) : copy.promptConnectFeature(feature);
      } else {
        message = copy.promptConnectAction[action ?? 'default'];
      }
    } else if (feature) {
      message = action === 'models' ? copy.promptSignInModelFeature(feature) : copy.promptSignInFeature(feature);
    } else {
      message = copy.promptSignInAction[action ?? 'default'];
    }

    const banner = createEl(doc, 'div', 'center-prompt-banner');
    banner.dataset.shellPart = 'center-prompt';
    banner.dataset.tone = tone;
    banner.setAttribute('role', 'status');
    banner.append(centerIcon(doc, tone === 'danger' ? 'alert' : 'sparkles'), createEl(doc, 'span', undefined, message));
    return banner;
  }

  private renderAccountCard(appName: string, pcName: string, blocked = false): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const { identity, runtime, busy, issue, pendingRevocation } = this._snapshot;
    const isRevoked = this.isSessionRevokedLocked();
    const isLandingGate = blocked && identity.status === 'signed-out' && !isRevoked && !(
      this._tunnelStatus
      && (this._tunnelStatus.state === 'app-not-running'
        || this._tunnelStatus.state === 'waking'
        || this._tunnelStatus.state === 'wake-failed'
        || this._tunnelStatus.state === 'unavailable')
    );
    const isTunnelApp = this._bootstrap.remoteAccess?.mode === 'pc-app-tunnel';

    const card = createEl(doc, 'section', 'card');
    card.setAttribute('data-shell-part', 'gate-card');
    if (isLandingGate) {
      card.dataset.layout = 'landing';
    }

    const promptBanner = this.renderAccountPromptBanner();
    if (promptBanner) {
      card.appendChild(promptBanner);
    }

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
    if (isLandingGate && isTunnelApp) {
      const eyebrowRow = createEl(doc, 'div', 'gate-eyebrow-row');
      eyebrowRow.appendChild(createEl(doc, 'span', 'eyebrow', copy.brandLabel));
      eyebrowRow.appendChild(createEl(doc, 'span', 'gate-carrier-badge', copy.gateTunnelBadge));
      titleBlock.appendChild(eyebrowRow);
    } else {
      titleBlock.appendChild(createEl(doc, 'span', 'eyebrow', copy.brandLabel));
    }
    const heading = createEl(doc, 'h1', 'title');
    titleBlock.appendChild(heading);
    brandRow.appendChild(titleBlock);
    header.appendChild(brandRow);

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
            const transport = this._tunnelTransport;
            if (!transport?.requestWake || this._wakingApp) return;
            const epoch = this._tunnelEpoch;
            const previousStatus = this._tunnelStatus;
            this._wakingApp = true;
            if (previousStatus) {
              this._tunnelStatus = { ...previousStatus, state: 'waking' };
            }
            this.render();
            void transport
              .requestWake()
              .then((nextStatus) => {
                if (this._tunnelEpoch !== epoch) return;
                const merged: NimiShellTunnelStatus = {
                  ...nextStatus,
                  ...(nextStatus.pcDisplayName || previousStatus?.pcDisplayName
                    ? { pcDisplayName: nextStatus.pcDisplayName ?? previousStatus?.pcDisplayName }
                    : {}),
                };
                this.setTunnelStatus(merged);
              })
              .catch(() => {
                if (this._tunnelEpoch !== epoch) return;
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
    } else if (this.isSessionRevokedLocked()) {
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
      const invalidConnection = issue?.area === 'runtime' && issue.reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID';
      heading.textContent = invalidConnection ? appName : copy.accountUnavailableTitle;
      subtitle.textContent = invalidConnection ? copy.connectionDetailsMissing : copy.accountUnavailableSubtitle;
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
      // State 1: Signed-out branded card (rich landing layout when locked auth-required gate)
      heading.textContent = appName;
      const { tagline, description, highlights } = this.appPresentation;
      if (tagline) {
        const taglineEl = createEl(doc, 'p', 'gate-tagline', tagline);
        taglineEl.dataset.shellPart = 'gate-tagline';
        subtitle.before(taglineEl);
      }
      subtitle.textContent =
        (description && description !== tagline ? description : undefined)
        || copy.signedOutSubtitle(appName);

      if (isLandingGate && highlights?.length) {
        const highlightsBox = createEl(doc, 'div', 'gate-highlights');
        highlightsBox.dataset.shellPart = 'gate-highlights';
        highlightsBox.appendChild(createEl(doc, 'p', 'gate-highlights-heading', copy.gateHighlightsHeading));
        const list = createEl(doc, 'ul', 'gate-highlights-list');
        for (const item of highlights) {
          const li = createEl(doc, 'li', 'gate-highlight-item');
          const body = createEl(doc, 'div', 'gate-highlight-body');
          body.appendChild(createEl(doc, 'span', 'gate-highlight-title', item.title));
          if (item.description) {
            body.appendChild(createEl(doc, 'span', 'gate-highlight-desc', item.description));
          }
          li.append(centerIcon(doc, 'check'), body);
          list.appendChild(li);
        }
        highlightsBox.appendChild(list);
        card.appendChild(highlightsBox);
      }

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

      if (isLandingGate) {
        const valueProp = createEl(doc, 'div', 'gate-value-prop');
        valueProp.dataset.shellPart = 'gate-value-prop';
        valueProp.append(
          centerIcon(doc, 'shield'),
          createEl(doc, 'span', undefined, isTunnelApp ? copy.gateTunnelValueProp : copy.gateDirectValueProp),
        );
        card.appendChild(valueProp);
      }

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
        subtitle.textContent = copy.pcOfflineSubtitle(pcName, copy.checkAgain);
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
        subtitle.textContent = issue?.actionHint === 'upgrade_sdk_or_runtime'
          ? copy.connectionDetailsMissing
          : copy.pcOfflineSubtitle(pcName, copy.connectPcCta);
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
      card.appendChild(createEl(doc, 'p', 'footnote', this._bootstrap.localDev ? copy.localDestinationNotice : copy.destinationNotice));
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

    return card;
  }

  private renderTechnicalDetails(): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const details = createEl(doc, 'details', 'details-box');
    details.setAttribute('data-shell-part', 'technical-details');
    details.appendChild(createEl(doc, 'summary', undefined, copy.technicalDetails));

    const body = createEl(doc, 'div', 'details-body');
    const payload = {
      connection: this._snapshot.runtime.status,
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

  private removeDock(): void {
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
      // An in-place partner manager can intercept the default route. Keep account access reachable.
      this.openCenter(this.getAttribute('handle-section') === 'account' ? { section: 'account' } : {});
    });

    dock.appendChild(trigger);
    return dock;
  }

  private updateFloatingDock(dock: HTMLElement, pcName: string): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const trigger = dock.querySelector<HTMLButtonElement>('.dock-icon-btn')!;
    const status = this._snapshot.runtime.status;
    const statusLabel = this._snapshot.identity.status !== 'signed-in' ? copy.statusSignedOut :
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
        ? declaredSlots.filter((slot) => this.isSlotAttentionNeeded(slot)).length
        : 0;
    const isAttentionNeeded =
      status === 'disconnected' || status === 'unavailable' || unsetSlotCount > 0;

    trigger.setAttribute('data-status', status);
    trigger.setAttribute('aria-expanded', String(!!this._centerTarget));
    if (isAttentionNeeded) {
      trigger.setAttribute('data-has-attention', 'true');
    } else {
      trigger.removeAttribute('data-has-attention');
    }
    const ariaParts = [copy.dockAriaLabel(statusLabel)];
    if (unsetSlotCount > 0) {
      ariaParts.push(copy.unsetSlotsBadgeLabel(unsetSlotCount));
    }
    trigger.setAttribute('aria-label', ariaParts.join(' · '));
    trigger.title = copy.dockTitle(statusLabel);
    trigger.querySelector('.dock-corner-badge')?.remove();
    if (this._snapshot.identity.status === 'signed-in' && (status === 'disconnected' || status === 'unavailable')) {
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

  }

  private appendSlotPicker(body: HTMLElement, slot: NimiDeclaredAiSlot): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const search = createEl(doc, 'input', 'search-input');
    search.type = 'search';
    search.placeholder = copy.searchModelsPlaceholder;
    search.setAttribute('aria-label', copy.searchModelsPlaceholder);
    search.value = this._drawerSearch;
    const tools = createEl(doc, 'fieldset', 'model-tools');
    tools.setAttribute('aria-label', copy.availableModels);
    const searchBox = createEl(doc, 'label', 'model-search');
    searchBox.append(centerIcon(doc, 'search'), search);
    tools.append(searchBox);
    const candidates = createEl(doc, 'div', 'candidate-list-container');
    candidates.dataset.shellPart = 'drawer-candidate-list';
    body.append(tools, candidates);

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

  private updateModelSummary(body: HTMLElement, slot: NimiDeclaredAiSlot, snapshot?: SlotConfig): void {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const summary = body.querySelector<HTMLElement>('.model-summary')!;
    const state = this.getSlotState(slot.slotId);
    const header = createEl(doc, 'div', 'model-summary-header');
    const label = createEl(doc, 'div', 'summary-label', copy.currentModel);
    // Only an absent record can be seeded. An unresolved Local route is already configured.
    if (this.scope?.client?.aiConfig?.seedFromAccountDefault
      && this.getDeclaredSlots().some(item => this._slotSnapshots.get(this.resolveRecordSlotId(item))?.config === null)) {
      const seed = createEl(doc, 'button', 'summary-action', this._drawerSeeding ? copy.applyingAccountDefaults : copy.applyAccountDefaultsCta);
      seed.type = 'button';
      seed.dataset.shellAction = 'seed-account-default';
      seed.disabled = this._drawerSaving || this._drawerSeeding;
      seed.addEventListener('click', () => { void this.seedSlotsFromAccountDefault(); });
      label.append(seed);
    }
    const title = createEl(doc, 'div', 'model-line');
    const name = state?.modelName || (state?.source === 'local' ? copy.currentMachineLocalOption : copy.unconfigured);
    title.append(createEl(doc, 'strong', 'model-current', name));
    const posture = classifySlotPosture(state ?? undefined);
    const posturePill = createEl(
      doc,
      'span',
      'posture-pill',
      posture === 'ready' ? copy.slotPostureReady : posture === 'blocked' ? copy.slotPostureBlocked : copy.slotPostureUnset,
    );
    posturePill.dataset.posture = posture;
    title.append(posturePill);
    if (state && state.source !== 'unset') {
      const source = createEl(doc, 'span', 'badge', copy.sourceLabels[state.source]);
      source.dataset.source = state.source;
      title.append(source);
    }
    const recordSlotId = this.resolveRecordSlotId(slot);
    const canClearSlot = Boolean(
      snapshot?.config
      && (this.getSlotsForRecord(recordSlotId).length === 1
        || snapshot.config.capabilities.some((entry) => entry.capabilityContract === slot.capabilityContract)),
    );
    if (canClearSlot) {
      const clear = createEl(doc, 'button', 'summary-action', copy.clearModel);
      clear.type = 'button';
      clear.dataset.shellAction = 'clear-slot';
      clear.disabled = this._drawerLoading || this._drawerSaving || this._drawerSeeding;
      clear.addEventListener('click', () => { void this.saveSlotChoice(slot, 'clear'); });
      title.append(clear);
    }
    header.append(label, title);
    const resource = snapshot?.effectiveSelections?.find(item => item.capabilityContract === slot.capabilityContract)?.resource;
    if (resource?.oneofKind === 'cloud') {
      const { connector, target: { target } } = resource.cloud;
      const info = [connector.label || connector.provider];
      if (name !== target.modelId) info.push(target.modelId);
      if (target.targetSource !== 'catalog') info.push(copy.cloudModelSources[target.targetSource], target.wireDialect);
      header.append(createEl(doc, 'span', 'current-cloud option-sub', info.filter(Boolean).join(' · ')));
    }
    const existing = summary.querySelector('.model-summary-header');
    if (!existing) summary.prepend(header);
    else if (!existing.isEqualNode(header)) existing.replaceWith(header);

    const existingCloudNotice = body.querySelector<HTMLElement>('.cloud-notice');
    if (state?.source === 'cloud') {
      if (!existingCloudNotice) {
        const notice = createEl(doc, 'div', 'cloud-notice');
        notice.setAttribute('role', 'note');
        notice.append(centerIcon(doc, 'alert'), createEl(doc, 'span', undefined, copy.cloudPrivacyCostNotice));
        summary.after(notice);
      } else {
        const span = existingCloudNotice.querySelector('span');
        if (span && span.textContent !== copy.cloudPrivacyCostNotice) {
          span.textContent = copy.cloudPrivacyCostNotice;
        }
      }
    } else {
      existingCloudNotice?.remove();
    }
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
      body.querySelector('.model-summary')!.append(section);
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
    const snapshot = this._slotSnapshots.get(this.resolveRecordSlotId(activeSlot));
    this.updateModelSummary(body, activeSlot, snapshot);
    this.updateReasoningControl(body, activeSlot, snapshot);
    const results = this._slotCandidates.get(activeSlot.slotId);
    const tools = body.querySelector<HTMLFieldSetElement>('.model-tools')!;
    let actions = tools.querySelector<HTMLElement>('.cloud-actions');
    if (this._drawerLoading) actions?.remove();
    if (!actions && !this._drawerLoading && results) {
      const ready = results.connectors.filter((connector) => connector.state === 'ready');
      if (ready.length) {
        const route = snapshot?.config?.capabilities.find((entry) => entry.capabilityContract === activeSlot.capabilityContract)?.route;
        actions = createCloudModelActions(
          doc, copy, ready, route?.oneofKind === 'cloud' ? route.cloud.connectorRef : undefined,
          async (refresh) => {
            tools.setAttribute('aria-busy', 'true');
            tools.disabled = true;
            try {
              await this.loadCandidatesForSlot(activeSlot, this.scope, this._slotCacheEpoch, { refresh });
              if (!candidates.isConnected) return;
              this.populateDrawerCandidateList(candidates, activeSlot);
              const intent = this._slotSnapshots.get(this.resolveRecordSlotId(activeSlot))?.config?.capabilities
                .find((entry) => entry.capabilityContract === activeSlot.capabilityContract);
              if (activeSlot.capabilityContract === 'text.generate'
                && intent?.route.oneofKind === 'cloud' && intent.route.cloud.connectorRef === refresh) {
                // The active model may not appear in the current search results.
                await this.refreshSlotInternal(activeSlot.slotId);
              }
            } finally {
              tools.removeAttribute('aria-busy');
              tools.disabled = this._drawerSaving || this._drawerSeeding;
            }
          },
          (connectorRef, target) => this.saveSlotChoice(activeSlot, cloudIntent(connectorRef, target), true),
        );
        tools.append(actions);
      }
    }
    tools.disabled = this._drawerSaving || this._drawerSeeding || tools.hasAttribute('aria-busy');
    const waiting = snapshot?.saved && snapshot.effectiveSelections === undefined;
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
    const voiceId = this._slotStates.get(activeSlot.slotId)?.voiceId;
    let section = body.querySelector<HTMLElement>('.voice-section');
    if (activeSlot.capabilityContract !== 'audio.synthesize' || (!voices.length && !voiceId)) {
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
      body.querySelector('.model-summary')!.append(section);
    }
    const select = section.querySelector('select')!;
    select.disabled = this._drawerSaving || this._drawerSeeding;
    const options = [{ voiceId: '', name: copy.defaultVoiceOption }, ...voices];
    const unlisted = voiceId && !voices.some((voice) => voice.voiceId === voiceId) ? voiceId : undefined;
    if (unlisted) options.push({ voiceId: unlisted, name: copy.savedVoiceOption(unlisted) });
    if (options.length !== select.options.length || options.some((voice, i) =>
      select.options[i]!.value !== voice.voiceId || select.options[i]!.text !== voice.name
      || select.options[i]!.disabled !== (voice.voiceId === unlisted))) {
      select.replaceChildren(...options.map(({ voiceId, name }) => {
        const option = createEl(doc, 'option', undefined, name);
        option.value = voiceId;
        option.disabled = voiceId === unlisted;
        return option;
      }));
    }
    select.value = voiceId ?? '';
  }

  private formatSlotSelectOptionLabel(slot: NimiDeclaredAiSlot): string {
    const copy = getShellCopy(this._locale);
    const label = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
    const posture = classifySlotPosture(this.getSlotState(slot.slotId) ?? undefined);
    const parts = [label];
    if (slot.capabilityContract && label !== slot.capabilityContract) {
      parts.push(slot.capabilityContract);
    }
    if (posture === 'ready') parts.push(copy.slotPostureReady);
    else if (posture === 'blocked') parts.push(copy.slotPostureBlocked);
    return parts.join(' · ');
  }

  private updateModelsPromptBanner(body: HTMLElement, activeSlot: NimiDeclaredAiSlot): void {
    const existing = body.querySelector<HTMLElement>('[data-shell-part="center-prompt"]');
    const prompt = this._centerPrompt;
    if (!prompt || this._centerPromptKind !== 'slot') {
      existing?.remove();
      return;
    }
    if (prompt.slotId && prompt.slotId !== activeSlot.slotId) {
      existing?.remove();
      return;
    }
    const posture = classifySlotPosture(this.getSlotState(activeSlot.slotId) ?? undefined);
    if (posture === 'ready') {
      this._centerPrompt = null;
      this._centerPromptKind = null;
      existing?.remove();
      return;
    }
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const feature = prompt.feature?.trim() || undefined;
    const slotLabel = activeSlot.label || modelConfigCapabilityFallbackLabel(activeSlot.capabilityContract);
    const tone = posture === 'blocked' ? 'danger' : 'warning';
    const message = posture === 'blocked'
      ? (feature ? copy.promptSlotBlockedFeature(feature) : copy.promptSlotBlockedSlot(slotLabel))
      : (feature ? copy.promptSlotUnsetFeature(feature) : copy.promptSlotUnsetSlot(slotLabel));
    const next = createEl(doc, 'div', 'center-prompt-banner');
    next.dataset.shellPart = 'center-prompt';
    next.dataset.tone = tone;
    next.setAttribute('role', 'status');
    next.append(centerIcon(doc, tone === 'danger' ? 'alert' : 'sparkles'), createEl(doc, 'span', undefined, message));
    if (!existing) {
      body.prepend(next);
    } else if (!existing.isEqualNode(next)) {
      existing.replaceWith(next);
    }
  }

  private renderModels(existing: HTMLElement | null): HTMLElement {
    const doc = this.ownerDocument;
    const copy = getShellCopy(this._locale);
    const declaredSlots = this.getDeclaredSlots();
    const activeSlot =
      declaredSlots.find((s) => s.slotId === this._activeDrawerSlotId) ?? declaredSlots[0];
    const slotsKey = JSON.stringify(declaredSlots.map((s) => [
      s.slotId,
      this.resolveRecordSlotId(s),
      s.capabilityContract,
      s.label ?? '',
      isSlotLocalOnly(s) ? 1 : 0,
      slotAllowedRoutesKey(s),
      s.requiredFeatures ?? null,
    ]));

    if (
      existing
      && activeSlot
      && existing.dataset.slotId === activeSlot.slotId
      && existing.lang === this._locale
      && existing.dataset.slotsKey === slotsKey
    ) {
      const slotSelect = existing.querySelector<HTMLSelectElement>('select.slot-select');
      if (slotSelect) {
        declaredSlots.forEach((slot, idx) => {
          const opt = slotSelect.options[idx];
          const text = this.formatSlotSelectOptionLabel(slot);
          if (opt && opt.text !== text) opt.text = text;
        });
        slotSelect.value = activeSlot.slotId;
      }
      this.updateModelsPromptBanner(existing, activeSlot);
      this.updateSlotPicker(existing, activeSlot);
      return existing;
    }

    const body = createEl(doc, 'section', 'center-models');
    body.dataset.shellPart = 'models';
    if (!activeSlot) return body;
    body.dataset.slotId = activeSlot.slotId;
    body.dataset.slotsKey = slotsKey;
    body.lang = this._locale;
    this.updateModelsPromptBanner(body, activeSlot);
    if (declaredSlots.length === 1) {
      body.append(createEl(doc, 'h2', 'center-subtitle', activeSlot.label || modelConfigCapabilityFallbackLabel(activeSlot.capabilityContract)));
    }

    // Slot switcher: compact <select> for large catalogs (>6 slots), inline tablist for 2..6 slots
    if (declaredSlots.length > 6) {
      const bar = createEl(doc, 'div', 'slot-picker-bar');
      const label = createEl(doc, 'label', 'slot-picker-label', copy.selectCapabilityLabel);
      const select = createEl(doc, 'select', 'select-input slot-select');
      select.id = 'nimi-slot-select';
      select.dataset.shellPart = 'slot-select';
      label.htmlFor = select.id;
      for (const slot of declaredSlots) {
        const opt = createEl(doc, 'option', undefined, this.formatSlotSelectOptionLabel(slot));
        opt.value = slot.slotId;
        select.appendChild(opt);
      }
      select.value = activeSlot.slotId;
      select.addEventListener('change', () => {
        if (select.value) this.openCenter({ section: 'models', slotId: select.value });
      });
      bar.append(label, select);
      body.appendChild(bar);
    } else if (declaredSlots.length > 1) {
      const tabs = createEl(doc, 'div', 'slot-tabs');
      tabs.setAttribute('role', 'tablist');
      for (const slot of declaredSlots) {
        const tabLabel = slot.label || modelConfigCapabilityFallbackLabel(slot.capabilityContract);
        const tab = createEl(doc, 'button', 'slot-tab', tabLabel);
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('data-slot-id', slot.slotId);
        tab.setAttribute('data-active', String(slot.slotId === activeSlot.slotId));
        tab.setAttribute('aria-selected', String(slot.slotId === activeSlot.slotId));
        tab.addEventListener('click', () => this.openCenter({ section: 'models', slotId: slot.slotId }));
        tabs.appendChild(tab);
      }
      body.appendChild(tabs);
    }

    if (isSlotLocalOnly(activeSlot)) {
      const localBadge = createEl(doc, 'span', 'badge', copy.localOnlyBadge);
      localBadge.setAttribute('data-source', 'local');
      body.appendChild(localBadge);
    }

    body.append(createEl(doc, 'div', 'model-summary'));
    this.appendSlotPicker(body, activeSlot);
    return body;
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

    const resource = this._slotSnapshots.get(this.resolveRecordSlotId(activeSlot))?.effectiveSelections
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
    if (!filtered.length) {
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
      const modelSource = isSelected && currentCloud ? currentCloud.target.target.targetSource : candidate.cloudTarget?.target.targetSource;
      if (modelSource && modelSource !== 'catalog') {
        const source = createEl(doc, 'span', 'badge', copy.cloudModelSources[modelSource]);
        source.setAttribute('data-model-source', modelSource);
        badges.appendChild(source);
      }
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
      if (isSelected) badges.append(centerIcon(doc, 'check'));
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
