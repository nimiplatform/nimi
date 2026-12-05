export {
  convertShellFileSrc,
  hasElectronRuntime,
  hasNimiShellRuntime,
  invokeShell,
  listenShell,
} from './shell-api.js';
export type { NimiShellRuntimeBridgeResult } from './shell-api.js';
export {
  bindNimiAppChrome, updateNimiAppChromeState, executeNimiAppChromeCommand,
  unbindNimiAppChrome, subscribeNimiAppChromeCommands, subscribeNimiAppChromeState,
  parseNimiChromeState,
} from './app-chrome.js';
export { installNimiShellRuntimeBridge } from '../bootstrap/runtime-bridge.js';
export { hasElectronInvoke, hasShellHostInvoke } from './env.js';
export { invoke, invokeChecked, BridgeError } from './invoke.js';
export {
  extractShellBridgeErrorCode,
  getShellBridgeUserMessageProjection,
  parseShellBridgeJsonPayload,
  toShellBridgeNimiError,
  toShellBridgeUserMessage,
} from './nimi-error.js';
export type {
  ShellBridgeNimiErrorOptions,
  ShellBridgeStructuredError,
  ShellBridgeUserMessageProjection,
} from './nimi-error.js';
export { getRuntimeDefaults } from './runtime-defaults.js';
export {
  getDaemonStatus,
  startDaemon,
  restartDaemon,
  getDaemonConfig,
  setDaemonConfig,
} from './runtime-daemon.js';
export {
  beginRuntimeAccountLogin,
  completeRuntimeAccountLogin,
  getRuntimeAccountSessionStatus,
  getRuntimeAccountSessionStatusResponse,
  invokeRuntimeAccountRealmUnary,
  logoutRuntimeAccount,
  parseDesktopAccountSessionEvent,
  parseDesktopAccountBeginLoginResponse,
  parseDesktopAccountRealmUnaryResponse,
  parseDesktopAccountSessionStatus,
  subscribeRuntimeAccountSessionEvents,
  switchRuntimeAccount,
} from './runtime-account.js';
export type {
  DesktopAccountBeginLoginInput,
  DesktopAccountCompleteLoginInput,
  DesktopAccountProjection,
  DesktopAccountRealmUnaryInput,
  DesktopAccountSessionDeliveryKind,
  DesktopAccountSessionEvent,
  DesktopAccountSessionSubscriptionHandlers,
  DesktopAccountSessionState,
  DesktopAccountSessionStatus,
} from './runtime-account.js';
export {
  oauthListenForCode,
  createStandardShellOAuthCodeBridge,
} from './oauth.js';
export {
  normalizeShellExternalUrl,
  openExternalUrl,
  confirmDialog,
  startWindowDrag,
  focusMainWindow,
  getShellHostLocale,
} from './ui.js';
export {
  openShellFileDialog,
  revealShellFile,
  exportShellSaveFile,
  writeShellArtifact,
} from './files.js';
export type {
  ShellFileDialogFilter,
  ShellFileDialogOpenPayload,
  ShellFileDialogOpenResult,
  ShellFileRevealResult,
  ShellExportSaveFilePayload,
  ShellExportSaveFileResult,
  ShellArtifactWritePayload,
  ShellArtifactWriteResult,
} from './files.js';
export {
  floatingWindowSetBounds,
  floatingWindowSetIgnoreCursorEvents,
  floatingWindowSetAlwaysOnTop,
  floatingWindowHide,
  floatingWindowClose,
  floatingWindowBeginManualDrag,
  floatingWindowMoveManualDrag,
  floatingWindowConstrainToVisibleArea,
} from './floating-window.js';
export type {
  FloatingWindowBounds,
  FloatingWindowIgnoreCursorEventsOptions,
  FloatingWindowManualDragOrigin,
  FloatingWindowMoveDelta,
  FloatingWindowConstrainResult,
} from './floating-window.js';
export { createNimiLocalAppStandardShellSurface } from './local-app.js';
export type { NimiLocalAppStandardShellSurface } from './local-app.js';
export { getNimiLocalAppSessionStatus } from './local-app-validation.js';
export type { NimiLocalAppSessionStatus } from './local-app-validation.js';
export type {
  NimiLocalAppConversationSubscription,
  NimiLocalAppRealtimeSubscription,
} from './local-app-streams.js';
export { generateNimiLocalAppTextCandidate } from './local-app-ai.js';
export type {
  NimiLocalAppTextCandidateInput,
  NimiLocalAppTextTurnInput,
  NimiLocalAppTextCandidateMessage,
  NimiLocalAppTextCandidateResult,
} from './local-app-ai.js';
export {
  getNimiLocalAppSharedAgentAIConfig,
  overwriteNimiLocalAppSharedAgentAIConfig,
} from './local-app-ai-config.js';
export {
  cancelNimiLocalAppConversationFollowUp,
  getNimiLocalAppConversationSnapshot,
  openNimiLocalAppConversation,
  readNimiLocalAppConversationMessage,
  sendNimiLocalAppConversationTurn,
  subscribeNimiLocalAppConversation,
} from './local-app-conversation.js';
export type { NimiLocalAppConversationScopeInput } from './local-app-conversation.js';
export {
  openNimiLocalAppAssetMediaUrl,
  readNimiLocalAppStorageJson,
  removeNimiLocalAppStorageJson,
  writeNimiLocalAppStorageJson,
} from './local-app-storage.js';
export type {
  NimiLocalAppStorageDocument,
  NimiLocalAppStorageRemoveResult,
} from './local-app-storage.js';
export {
  createNimiLocalAppWorldCore,
  getNimiLocalAppWorldCore,
  getNimiLocalAppWorldCreationEligibility,
  replaceNimiLocalAppWorldCore,
  listNimiLocalAppWorldCores,
  listNimiLocalAppRealmChats,
  listNimiLocalAppWorldCharacters,
  getNimiLocalAppWorldCharacter,
  createNimiLocalAppWorldCharacter,
  replaceNimiLocalAppWorldCharacter,
  listNimiLocalAppWorldEntities,
  getNimiLocalAppWorldEntity,
  createNimiLocalAppWorldEntity,
  listNimiLocalAppWorldRelationships,
  getNimiLocalAppWorldRelationship,
} from './local-app-realm.js';
export type {
  NimiLocalAppWorldCoreListInput,
  NimiLocalAppWorldCharacterListInput,
  NimiLocalAppWorldEntityListInput,
  NimiLocalAppWorldRelationshipListInput,
} from './local-app-realm.js';
export {
  getNimiLocalAppAgentAutonomySnapshot,
  getNimiLocalAppAgentPresentationSnapshot,
  readNimiLocalAppAgentPresentationAsset,
  commitNimiLocalAppAgentPresentation,
  updateNimiLocalAppAgentAutonomy,
  updateNimiLocalAppAgentConversationContext,
  openNimiLocalAppAiRealtime,
  openNimiLocalAppRealmRealtime,
  subscribeNimiLocalAppRealmRealtime,
  ackNimiLocalAppRealmRealtime,
  closeNimiLocalAppRealmRealtimeSubscription,
  closeNimiLocalAppRealmRealtimeChannel,
  openNimiLocalAppAgentRealtime,
  appendNimiLocalAppAiRealtimeInput,
  appendNimiLocalAppAgentRealtimeInput,
  submitNimiLocalAppAiRealtimeOwnerControl,
  subscribeNimiLocalAppAiRealtime,
  subscribeNimiLocalAppAgentRealtime,
  getNimiLocalAppAgentRealtimeStatus,
  interruptNimiLocalAppAiRealtimeOutput,
  interruptNimiLocalAppAgentRealtimeOutput,
  closeNimiLocalAppAiRealtime,
  closeNimiLocalAppAgentRealtime,
  putNimiLocalAppActivity,
  listNimiLocalAppActivities,
  subscribeNimiLocalAppActivityChanges,
  markNimiLocalAppActivityRead,
  openNimiLocalAppActivity,
  subscribeNimiLocalAppActivityOpenRequests,
  completeNimiLocalAppActivityOpenRequest,
} from './local-app-agent-activity.js';
export type {
  NimiLocalAppAgentConfigureShellSurface,
  NimiLocalAppActivityShellSurface,
} from './local-app-agent-activity.js';
export {
  openDesktopIntent,
} from './desktop-open.js';
export {
  invokeAvatarHostHandoffMechanic,
} from './avatar-host-handoff.js';
export {
  getShellPlatformProjection,
} from './platform-projection.js';
export {
  createAgentCenterShellBridge,
  importAgentCenterAvatarAsset,
  importAgentCenterBackground,
  importAgentCenterResourcePack,
} from './agent-center.js';
export type {
  NimiDesktopOpenRendererRequest,
  NimiDesktopOpenResult,
} from './desktop-open.js';
export type {
  ShellPlatformProjectionPayload,
  ShellPlatformProjectionResult,
} from './platform-projection.js';
export type {
  AgentCenterAvatarAssetImportPayload,
  AgentCenterAvatarAssetImportResult,
  AgentCenterBackgroundImportPayload,
  AgentCenterBackgroundImportResult,
  AgentCenterResourcePackImportPayload,
  AgentCenterResourcePackImportResult,
  AgentCenterShellBridge,
} from './agent-center.js';
export type {
  JsonPrimitive,
  JsonValue,
  JsonObject,
  RuntimeDefaults,
  RealmDefaults,
  RuntimeExecutionDefaults,
  RuntimeBridgeDaemonStatus,
  RuntimeBridgeConfigGetResult,
  RuntimeBridgeConfigSetResult,
  ConfirmDialogPayload,
  ConfirmDialogResult,
} from './types.js';
export {
  assertRecord,
  isJsonObject,
  parseOptionalJsonObject,
  parseOptionalNumber,
  parseOptionalString,
  parseRequiredString,
  parseRuntimeDefaults,
  parseRuntimeBridgeDaemonStatus,
  parseRuntimeBridgeConfigGetResult,
  parseRuntimeBridgeConfigSetResult,
  parseConfirmDialogResult,
} from './types.js';

export { getNimiContentRefusalNotice, subscribeNimiContentRefusalNotice, dismissNimiContentRefusalNotice, retireNimiContentRefusalPresentation } from './content-refusal.js';
export type { NimiContentRefusalNotice } from './content-refusal.js';
