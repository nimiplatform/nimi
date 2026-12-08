import { ensureNimiShellMounted, registerNimiShellElements } from './elements/register.js';

// Side-effect registration for `@nimiplatform/app-shell/runtime` consumers
// (Electron `carrier: native` renderer entries and test environments).
registerNimiShellElements();

export { getNimiShell, waitForNimiShell } from './index.js';
export type * from './index.js';

export { createNimiAppSession } from './core/app-session.js';
export type {
  NimiDesktopAppPlatform,
  NimiRemoteAppPlatform,
  WebAppContextChange,
  WebAppRevisit,
} from './core/app-session.js';
export { createWebNimiAppSession } from './core/web.js';
export { createDesktopNimiAppSession } from './core/desktop.js';
export {
  RendererBridgeError,
  createNimiLocalAppStandardShellSurface,
  getShellHostLocale,
  hasElectronInvoke,
  hasElectronRuntime,
  hasShellHostInvoke,
  invokeBridge,
  invokeShell,
  listenShell,
  openDesktopIntent,
} from './core/renderer-bridge.js';
export {
  extractModelPickerCapabilityOptions,
  extractModelPickerSourceOptions,
  filterModelPickerCandidates,
  groupModelPickerCandidates,
  modelConfigCapabilityFallbackLabel,
  modelConfigCapabilityPosture,
  modelConfigHasExactCloudTarget,
  modelConfigHasExactExternalTarget,
  modelConfigJsonHasExactCloudTarget,
  modelConfigMissingRequiredFeatures,
} from './core/model-helpers.js';
export type {
  ModelConfigCapabilityPosture,
  ModelConfigEffectiveSelectionProjection,
  ModelPickerBadge,
  ModelPickerBadgeTone,
  ModelPickerCandidateAdapter,
  ModelPickerDetailRow,
  ModelPickerGroup,
} from './core/model-helpers.js';
export {
  DEFAULT_NIMI_SHELL_ACCENT,
  DEFAULT_NIMI_SHELL_RADIUS,
  DEFAULT_NIMI_SHELL_Z_INDEX,
  buildThemePalette,
  contrastRatio,
  detectSystemTone,
  normalizeSurfaceTone,
  parseCssColor,
  relativeLuminance,
  resolveAccessibleAccent,
  resolveSurfaceTone,
} from './core/theme.js';
export type { NimiShellThemePalette, RgbColor } from './core/theme.js';
export {
  FORBIDDEN_PRIMARY_UI_JARGON,
  NIMI_SHELL_COPY,
  detectShellLocale,
  getShellCopy,
  normalizeShellLocale,
} from './core/i18n.js';
export type { NimiShellCopy } from './core/i18n.js';
export { isSameOriginUrl, matchesTunnelRoute, resolveRequestUrl } from './core/tunnel-route-matcher.js';
export {
  createFailClosedTunnelResponse,
  createShellTunnelTransportAdapter,
  extractSdkRemoteTunnelClient,
  isSdkRemoteTunnelClient,
  mapRemoteTunnelStatus,
  mapRemoteWakeResult,
  type ShellTunnelAdapterOptions,
} from './core/tunnel-adapter.js';
export {
  NIMI_PRELOAD_BRIDGE_KEY,
  installNimiShellPreload,
  readBootstrapFromDocument,
} from './browser/preload-bridge.js';
export type {
  NimiShellPreloadBridgeHandle,
  NimiShellPreloadUnavailableState,
} from './browser/preload-bridge.js';
export { NimiShellCustomElement } from './elements/nimi-shell.js';
export { NimiStatusPillCustomElement } from './elements/nimi-status-pill.js';
export { NimiModelPillCustomElement } from './elements/nimi-model-pill.js';
export { ensureNimiShellMounted, registerNimiShellElements };
