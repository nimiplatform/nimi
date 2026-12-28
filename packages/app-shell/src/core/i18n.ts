import type { ModelConfigReasoningLevel } from '@nimiplatform/sdk/ai';
import type { NimiRequireRuntimeAction, NimiShellLocale, NimiShellSlotSource } from './types.js';

export interface NimiShellCopy {
  readonly brandLabel: string;
  readonly defaultAppName: string;
  readonly defaultPcName: string;
  readonly signInCta: string;
  readonly signingIn: string;
  readonly signOut: string;
  readonly cancelSignIn: string;
  readonly openNimiHome: string;
  readonly manageAccountInHome: string;
  readonly connectPcCta: string;
  readonly connectingPc: string;
  readonly disconnect: string;
  readonly retryNow: string;
  readonly checkAgain: string;
  readonly cancel: string;
  readonly close: string;
  readonly checkingAccount: string;
  readonly signedOutSubtitle: (appName: string) => string;
  readonly signedInLabel: string;
  readonly centerTitle: string;
  readonly overviewHeading: string;
  readonly connectionAndAccessHeading: string;
  readonly accountHeading: string;
  readonly backToModels: string;
  readonly backToApp: string;
  readonly currentAppLabel: string;
  readonly openNimiHomeDesktop: string;
  readonly manageConnectionsInHome: string;
  readonly openConnectionsFailed: string;
  readonly connectionOptionsAriaLabel: (device: string, status: string) => string;
  readonly checkConnection: string;
  readonly checkingConnection: string;
  readonly connectionHealthyNotice: string;
  readonly localHostConnectionNote: string;
  readonly remoteHostConnectionNote: string;
  readonly disconnectThisApp: string;
  readonly disconnectConfirmTitle: string;
  readonly disconnectConfirmBody: (appName: string, pcName: string) => string;
  readonly disconnectConfirmWarning: string;
  readonly confirmDisconnectCta: string;
  readonly signOutConfirmTitle: string;
  readonly signOutConfirmBody: (appName: string) => string;
  readonly confirmSignOutCta: string;
  readonly currentAccountRole: string;
  readonly accessScopeLabel: string;
  readonly accessScopeTitle: (appName: string) => string;
  readonly accessScopePledge: string;
  readonly accessScopeModelsTitle: string;
  readonly accessScopeModelsDesc: string;
  readonly accessScopeAgentsViewTitle: string;
  readonly accessScopeAgentsViewDesc: string;
  readonly accessScopeAgentsManageTitle: string;
  readonly accessScopeAgentsManageDesc: string;
  readonly accessScopeTunnelTitle: string;
  readonly accessScopeTunnelDesc: string;
  readonly accessScopeStorageTitle: string;
  readonly accessScopeStorageDesc: string;
  readonly overviewAllReady: string;
  readonly overviewConfiguredCount: (ready: number, total: number) => string;
  readonly overviewPendingCount: (count: number) => string;
  readonly overviewBlockedCount: (count: number) => string;
  readonly overviewTabAttentionLabel: (count: number) => string;
  readonly searchCapabilitiesPlaceholder: string;
  readonly noCapabilityMatches: string;
  readonly selectCapabilityLabel: string;
  readonly slotPostureReady: string;
  readonly slotPostureUnset: string;
  readonly slotPostureBlocked: string;
  readonly overviewSlotBlockedTitle: (slotLabel: string) => string;
  readonly overviewSlotBlockedBody: string;
  readonly changeModelCta: string;
  readonly openPartnersCardHint: string;
  readonly openPartnersCta: string;
  readonly cloudPrivacyCostNotice: string;
  readonly ambientAuthorizedPrefix: string;
  readonly clearModelConfirmTitle: (slotLabel: string) => string;
  readonly clearModelConfirmBody: string;
  readonly confirmClearCta: string;
  readonly partnerDetails: string;
  readonly agentsHeading: string;
  readonly openPartnersInHome: string;
  readonly managePartner: string;
  readonly noPartners: string;
  readonly partnersUnavailable: string;
  readonly agentsLoading: string;
  readonly agentLoadFailed: string;
  readonly reloadApp: string;
  readonly agentReadFailed: string;
  readonly sectionUnavailable: string;
  readonly partnerScope: string;
  readonly onboardingStep1: string;
  readonly onboardingStep2: string;
  readonly onboardingStep3: (appName: string) => string;
  readonly gateTunnelBadge: string;
  readonly gateHighlightsHeading: string;
  readonly gateDirectValueProp: string;
  readonly gateTunnelValueProp: string;
  readonly promptSignInFeature: (feature: string) => string;
  readonly promptSignInModelFeature: (feature: string) => string;
  readonly promptSignInAction: Readonly<Record<NimiRequireRuntimeAction | 'default', string>>;
  readonly promptConnectFeature: (feature: string) => string;
  readonly promptConnectModelFeature: (feature: string) => string;
  readonly promptConnectAction: Readonly<Record<NimiRequireRuntimeAction | 'default', string>>;
  readonly promptConnectingFeature: (feature: string) => string;
  readonly promptConnectingDefault: string;
  readonly promptRevokedFeature: (feature: string) => string;
  readonly promptRevokedDefault: string;
  readonly promptSlotUnsetFeature: (feature: string) => string;
  readonly promptSlotUnsetSlot: (slotLabel: string) => string;
  readonly promptSlotBlockedFeature: (feature: string) => string;
  readonly promptSlotBlockedSlot: (slotLabel: string) => string;
  readonly destinationNotice: string;
  readonly localDestinationNotice: string;
  readonly aboutApp: string;
  readonly learnNimi: string;
  readonly unboundTitle: string;
  readonly unboundSubtitle: string;
  readonly unboundStep1: string;
  readonly unboundStep2: string;
  readonly unboundStep3: string;
  readonly openPcSetup: string;
  readonly waitingForPcTitle: (pcName: string) => string;
  readonly waitingForPcSubtitle: (pcName: string, appName: string) => string;
  readonly awaitingApprovalTitle: (pcName: string) => string;
  readonly awaitingApprovalSubtitle: (pcName: string, appName: string) => string;
  readonly pcOfflineTitle: (pcName: string) => string;
  readonly pcOfflineSubtitle: (pcName: string, action: string) => string;
  readonly connectionDetailsMissing: string;
  readonly pcCheckingTitle: string;
  readonly pcCheckingSubtitle: string;
  readonly pcAppStoppedTitle: (appName: string) => string;
  readonly pcAppStoppedWakeEnabled: (appName: string, pcName: string) => string;
  readonly pcAppStoppedWakeDisabled: (appName: string, pcName: string) => string;
  readonly pcAppStoppedHomeUnavailable: (appName: string, pcName: string) => string;
  readonly pcAppWakeFailed: (appName: string, pcName: string) => string;
  readonly tunnelUnavailableTitle: (appName: string) => string;
  readonly tunnelUnavailableSubtitle: (appName: string, pcName: string) => string;
  readonly startAppOnPcCta: (appName: string) => string;
  readonly wakingAppOnPc: (appName: string) => string;
  readonly accessPausedTitle: string;
  readonly accessPausedSubtitle: string;
  readonly accessDeniedTitle: string;
  readonly accessDeniedSubtitle: string;
  readonly accountUnavailableTitle: string;
  readonly accountUnavailableSubtitle: string;
  readonly sessionRevokedTitle: string;
  readonly sessionRevokedSubtitle: string;
  readonly retryEndSession: string;
  readonly reconnectingBanner: (pcName: string) => string;
  readonly disconnectedDraftBanner: (pcName: string) => string;
  readonly statusConnected: string;
  readonly statusConnecting: string;
  readonly statusReconnecting: string;
  readonly statusDisconnected: string;
  readonly statusSignedOut: string;
  readonly dockAriaLabel: (statusLabel: string) => string;
  readonly myPcStatusHeading: string;
  readonly aiModelsHeading: string;
  readonly dockTitle: (statusLabel: string) => string;
  readonly unsetSlotsBadgeLabel: (count: number) => string;
  readonly viewDeviceStatus: string;
  readonly noModelSelected: string;
  readonly selectModelCta: string;
  readonly searchModelsPlaceholder: string;
  readonly reasoning: {
    readonly title: string;
    readonly hint: string;
    readonly unavailable: string;
    readonly levels: Readonly<Record<ModelConfigReasoningLevel, string>>;
  };
  readonly currentModel: string;
  readonly clearModel: string;
  readonly clearModelFailed: string;
  readonly unconfigured: string;
  readonly availableModels: string;
  readonly cloudModelSources: { readonly discovered: string; readonly direct: string };
  readonly cloudConnection: string;
  readonly chooseCloudConnection: string;
  readonly refreshCloudModels: string;
  readonly refreshingCloudModels: string;
  readonly cloudModelsRefreshed: string;
  readonly cloudRefreshFailed: string;
  readonly cloudOptionsFailed: string;
  readonly enterModelId: string;
  readonly modelId: string;
  readonly modelProtocol: string;
  readonly autoProtocol: string;
  readonly saveModel: string;
  readonly directModelInvalid: string;
  readonly cloudBindingRequired: string;
  readonly noModelMatches: string;
  readonly loadingModels: string;
  readonly noModelsAvailable: string;
  readonly localOnlyBadge: string;
  readonly currentMachineLocalOption: string;
  readonly currentMachineLocalHint: string;
  readonly voiceSectionLabel: string;
  readonly defaultVoiceOption: string;
  readonly savedVoiceOption: (voiceId: string) => string;
  readonly applyAccountDefaultsCta: string;
  readonly applyingAccountDefaults: string;
  readonly accountDefaultsApplied: string;
  readonly accountDefaultsApplyFailed: string;
  readonly savingModel: string;
  readonly savedAwaitingStatus: string;
  readonly refineModelSearch: string;
  readonly blockedModel: string;
  readonly modelSaved: string;
  readonly modelSaveFailed: string;
  readonly modelRevisionConflict: string;
  readonly verifiedLabel: string;
  readonly unverifiedLabel: string;
  readonly sourceLabels: Readonly<Record<NimiShellSlotSource, string>>;
  readonly technicalDetails: string;
  readonly copyDiagnostics: string;
  readonly copiedDiagnostics: string;
}

const EN_COPY: NimiShellCopy = {
  brandLabel: 'Nimi',
  defaultAppName: 'this App',
  defaultPcName: 'your Nimi PC',
  signInCta: 'Sign in with Nimi',
  signingIn: 'Signing in…',
  signOut: 'Sign out',
  cancelSignIn: 'Cancel sign-in',
  openNimiHome: 'Open Nimi Home Web',
  manageAccountInHome: 'Manage account in Nimi Home',
  connectPcCta: 'Connect to my Nimi PC',
  connectingPc: 'Connecting to your Nimi PC…',
  disconnect: 'Disconnect',
  retryNow: 'Retry now',
  checkAgain: 'Check again',
  cancel: 'Cancel',
  close: 'Close',
  checkingAccount: 'Checking your Nimi account…',
  signedOutSubtitle: (appName) => `Sign in with your Nimi account to use ${appName} with your own AI models and files.`,
  signedInLabel: 'Signed in with Nimi',
  centerTitle: 'Nimi Center',
  overviewHeading: 'Overview',
  connectionAndAccessHeading: 'Connection & access',
  accountHeading: 'Account & connection',
  backToModels: 'Back to AI models',
  backToApp: 'Back to App',
  currentAppLabel: 'Current App',
  openNimiHomeDesktop: 'Open Nimi Home',
  manageConnectionsInHome: 'Manage access in Nimi Home',
  openConnectionsFailed: 'Could not open this page. Select Connections & access in Nimi Home.',
  connectionOptionsAriaLabel: (device, status) => `${device}, ${status}, connection options`,
  checkConnection: 'Check connection',
  checkingConnection: 'Checking…',
  connectionHealthyNotice: 'Connection is active.',
  localHostConnectionNote: 'Managed by Nimi Home on this computer',
  remoteHostConnectionNote: 'Direct encrypted connection to this Nimi PC',
  disconnectThisApp: 'Disconnect this App',
  disconnectConfirmTitle: 'Disconnect from your Nimi PC?',
  disconnectConfirmBody: (appName, pcName) => `Only ${appName} will disconnect from ${pcName}. Your account stays signed in and other Apps are unaffected.`,
  disconnectConfirmWarning: 'Local drafts remain safe, but new requests are paused until you reconnect.',
  confirmDisconnectCta: 'Disconnect',
  signOutConfirmTitle: 'Sign out of this App?',
  signOutConfirmBody: (appName) => `You will sign out of ${appName} and close this connection. Other Apps stay signed in.`,
  confirmSignOutCta: 'Sign out',
  currentAccountRole: 'Current account',
  accessScopeLabel: 'Access scope',
  accessScopeTitle: (appName) => `${appName} · Active access`,
  accessScopePledge: "This App cannot read your cloud API keys, account password, or other Apps' private data.",
  accessScopeModelsTitle: 'AI model execution',
  accessScopeModelsDesc: 'Can send requests to a local model, an external service or a cloud model you choose. Your API keys stay private.',
  accessScopeAgentsViewTitle: 'Local partner access',
  accessScopeAgentsViewDesc: 'Views local partners available on your Nimi PC for this session.',
  accessScopeAgentsManageTitle: 'Local partner management',
  accessScopeAgentsManageDesc: 'Adjusts partner appearance, behavior, memory, and shared partner models.',
  accessScopeTunnelTitle: 'Remote PC App access',
  accessScopeTunnelDesc: 'Connects directly to this approved App running on your Nimi PC.',
  accessScopeStorageTitle: 'Isolated App storage',
  accessScopeStorageDesc: 'Stores data for this App separately from other Apps.',
  overviewAllReady: 'All ready',
  overviewConfiguredCount: (ready, total) => `${ready}/${total} ready`,
  overviewPendingCount: (count) => `${count} to set`,
  overviewBlockedCount: (count) => `${count} blocked`,
  overviewTabAttentionLabel: (count) => `${count} item${count === 1 ? '' : 's'} need attention`,
  searchCapabilitiesPlaceholder: 'Filter capabilities...',
  noCapabilityMatches: 'No matching capabilities.',
  selectCapabilityLabel: 'Capability',
  slotPostureReady: 'Ready',
  slotPostureUnset: 'Not set',
  slotPostureBlocked: 'Blocked',
  overviewSlotBlockedTitle: (slotLabel) => `${slotLabel}: currently unavailable`,
  overviewSlotBlockedBody: 'The selected model cannot run right now on this PC. Switch models or check your setup in Nimi Home.',
  changeModelCta: 'Change model',
  openPartnersCardHint: 'View or adjust local partners available to this App.',
  openPartnersCta: 'Open partners',
  cloudPrivacyCostNotice: 'When running, inputs may be sent outside your device. Your cloud provider may charge fees.',
  ambientAuthorizedPrefix: 'Access:',
  clearModelConfirmTitle: (slotLabel) => `Clear model for ${slotLabel}?`,
  clearModelConfirmBody: 'Only this model choice will be cleared. Other settings in this App stay unchanged.',
  confirmClearCta: 'Clear selection',
  partnerDetails: 'Manage appearance, models, and behavior in Nimi Home.',
  agentsHeading: 'Local agents',
  openPartnersInHome: 'View partners in Nimi Home',
  managePartner: 'Manage in Home',
  noPartners: 'No partners are available on this PC.',
  partnersUnavailable: 'Partner selection is unavailable for this connection.',
  agentsLoading: 'Loading partners…',
  agentLoadFailed: 'Could not load partner settings. Return to the App to save your work before reloading.',
  reloadApp: 'Reload App',
  agentReadFailed: 'Could not load partners. Check your PC connection.',
  sectionUnavailable: 'This setting is unavailable in the current session.',
  partnerScope: 'Manage partners on your PC in Nimi Home.',
  onboardingStep1: '1. Sign in with Nimi',
  onboardingStep2: '2. Connect your Nimi PC',
  onboardingStep3: (appName) => `3. Use ${appName}`,
  gateTunnelBadge: 'Runs on your Nimi PC',
  gateHighlightsHeading: 'What you can do',
  gateDirectValueProp: 'Choose local models, external services or cloud models. API keys stay private. Sharing data between apps requires your permission.',
  gateTunnelValueProp: 'Connect directly to your PC over an encrypted channel. When you use an external service or a cloud model, inputs may leave your PC.',
  promptSignInFeature: (feature) => `Sign in and connect your Nimi PC to use "${feature}".`,
  promptSignInModelFeature: (feature) => `Sign in and connect your Nimi PC to choose a model for "${feature}".`,
  promptSignInAction: {
    ai: 'Sign in and connect your Nimi PC to run AI features.',
    storage: 'Sign in and connect your Nimi PC to save and sync with your PC storage.',
    models: 'Sign in and connect your Nimi PC to choose AI models.',
    partners: 'Sign in and connect your Nimi PC to use local partners.',
    default: 'Sign in and connect your Nimi PC to continue.',
  },
  promptConnectFeature: (feature) => `Connect your Nimi PC to use "${feature}".`,
  promptConnectModelFeature: (feature) => `Connect your Nimi PC to choose a model for "${feature}".`,
  promptConnectAction: {
    ai: 'Connect your Nimi PC to run AI features.',
    storage: 'Connect your Nimi PC to save and sync with your PC storage.',
    models: 'Connect your Nimi PC to choose AI models.',
    partners: 'Connect your Nimi PC to use local partners.',
    default: 'Connect your Nimi PC to continue.',
  },
  promptConnectingFeature: (feature) => `Connecting your Nimi PC to use "${feature}"…`,
  promptConnectingDefault: 'Connecting your Nimi PC to continue…',
  promptRevokedFeature: (feature) => `Restore access for this App to use "${feature}".`,
  promptRevokedDefault: 'Restore access for this App to continue.',
  promptSlotUnsetFeature: (feature) => `Choose a model below before using "${feature}".`,
  promptSlotUnsetSlot: (slotLabel) => `Choose a model for ${slotLabel} below to continue.`,
  promptSlotBlockedFeature: (feature) => `The model for "${feature}" is currently unavailable. Choose another model to continue.`,
  promptSlotBlockedSlot: (slotLabel) => `The model for ${slotLabel} is currently unavailable. Choose another model to continue.`,
  destinationNotice: 'You will confirm your identity on the official Nimi website.',
  localDestinationNotice: 'Confirm the account signed in to Nimi Home on this computer.',
  aboutApp: 'About this App',
  learnNimi: 'Learn about Nimi',
  unboundTitle: 'Connect your Nimi PC first',
  unboundSubtitle: 'Your account does not have a Nimi PC linked yet. Link your computer to run AI and access your workspace.',
  unboundStep1: 'Open Nimi Home on your computer.',
  unboundStep2: 'Follow the link prompt to pair your Nimi PC in your account settings.',
  unboundStep3: 'Return here and select Check again.',
  openPcSetup: 'Open PC setup guide',
  waitingForPcTitle: (pcName) => `Connecting to ${pcName}…`,
  waitingForPcSubtitle: (pcName, appName) =>
    `Establishing a direct connection with ${pcName} for ${appName}. This happens automatically.`,
  awaitingApprovalTitle: (pcName) => `Confirm on ${pcName} in Nimi Home`,
  awaitingApprovalSubtitle: (pcName, appName) =>
    `Review the access prompt on ${pcName} in Nimi Home to allow ${appName} to connect.`,
  pcOfflineTitle: (pcName) => `${pcName} is offline or asleep`,
  pcOfflineSubtitle: (pcName, action) =>
    `Make sure ${pcName} is awake, connected to the internet, and running Nimi Home, then select ${action}.`,
  pcCheckingTitle: 'Checking your Nimi PC',
  connectionDetailsMissing: "This app couldn't read the connection details. Check for updates to Nimi Home and this app, then reconnect.",
  pcCheckingSubtitle: 'We could not confirm whether your Nimi PC is online right now. Try again shortly.',
  pcAppStoppedTitle: (appName) => `${appName} is not running on your PC`,
  pcAppStoppedWakeEnabled: (appName, pcName) =>
    `${appName} is installed on ${pcName} and ready to start remotely when you choose.`,
  pcAppStoppedWakeDisabled: (appName, pcName) =>
    `Remote start is turned off for ${appName}. Open ${appName} directly on ${pcName}, or enable remote start in Nimi Home.`,
  pcAppStoppedHomeUnavailable: (appName, pcName) =>
    `Nimi Home is not currently open on ${pcName} to start ${appName}. Launch ${appName} directly on your PC and check again.`,
  pcAppWakeFailed: (appName, pcName) =>
    `Could not start ${appName} on ${pcName}. Try starting it again, or open ${appName} directly on your PC.`,
  tunnelUnavailableTitle: (appName) => `${appName} is temporarily unavailable`,
  tunnelUnavailableSubtitle: (appName, pcName) =>
    `Make sure ${appName} is running on ${pcName}, then check again.`,
  startAppOnPcCta: (appName) => `Start ${appName} on my PC`,
  wakingAppOnPc: (appName) => `Starting ${appName} on your PC…`,
  accessPausedTitle: 'Connection paused on your PC',
  accessPausedSubtitle: 'Access for this App is currently paused. Resume access in Nimi Home or your account settings, then try again.',
  accessDeniedTitle: 'Access not allowed',
  accessDeniedSubtitle: 'This App does not currently have permission to connect. Check its access settings in Nimi Home.',
  accountUnavailableTitle: 'Could not verify your Nimi account',
  accountUnavailableSubtitle: 'Please check Nimi Home and try again.',
  sessionRevokedTitle: 'Session ended',
  sessionRevokedSubtitle: 'Your connection was closed to keep your data private. Sign in again to continue.',
  retryEndSession: 'Retry sign-out',
  reconnectingBanner: (pcName) => `Reconnecting to ${pcName}… Your draft is safe; sending is paused.`,
  disconnectedDraftBanner: (pcName) => `Disconnected from ${pcName}. Your draft is safe; reconnect to send.`,
  statusConnected: 'PC Connected',
  statusConnecting: 'Connecting…',
  statusReconnecting: 'Reconnecting…',
  statusDisconnected: 'PC Disconnected',
  statusSignedOut: 'Sign in with Nimi',
  dockAriaLabel: (statusLabel) => `Nimi Center · ${statusLabel}`,
  myPcStatusHeading: 'My Nimi PC',
  aiModelsHeading: 'AI Models',
  dockTitle: (statusLabel) => `${statusLabel} · Drag to move, click to open Nimi Center`,
  unsetSlotsBadgeLabel: (count) => `${count} model slot${count === 1 ? '' : 's'} not configured`,
  viewDeviceStatus: 'Check PC status',
  noModelSelected: 'Choose model',
  selectModelCta: 'Select model',
  searchModelsPlaceholder: 'Search models…',
  reasoning: {
    title: 'Thinking effort',
    hint: 'Higher effort can take longer and use more tokens.',
    unavailable: "This model can't use the saved setting. Choose another level or restore the model default.",
    levels: { default: 'Model default', disabled: 'Off', 'model-default': 'On', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', maximum: 'Maximum' },
  },
  cloudModelSources: { discovered: 'Live', direct: 'Custom' },
  currentModel: 'Current model',
  clearModel: 'Clear selection',
  clearModelFailed: 'Could not clear this model selection. Please try again.',
  unconfigured: 'Not configured',
  availableModels: 'Available models',
  cloudConnection: 'Cloud connection',
  chooseCloudConnection: 'Choose connection',
  refreshCloudModels: 'Refresh models',
  refreshingCloudModels: 'Refreshing…',
  cloudModelsRefreshed: 'Model list refreshed.',
  cloudRefreshFailed: 'Couldn\'t refresh the model list. Your previous results are still shown.',
  cloudOptionsFailed: 'Couldn\'t load all cloud models.',
  enterModelId: 'Enter model ID',
  modelId: 'Model ID',
  modelProtocol: 'Advanced · API protocol',
  autoProtocol: 'Automatic',
  saveModel: 'Save model',
  directModelInvalid: 'Check the model ID and connection settings in Nimi Home.',
  cloudBindingRequired: "Set up this model's deployment or invocation ID in Nimi Home first.",
  noModelMatches: 'No matching models.',
  loadingModels: 'Loading available models…',
  noModelsAvailable: 'No models are available for this slot yet. Configure models in Nimi Home.',
  localOnlyBadge: 'On-device only',
  currentMachineLocalOption: "Use this PC's active local model",
  currentMachineLocalHint: 'Runs directly on your Nimi PC without changing your PC model settings.',
  voiceSectionLabel: 'Voice',
  defaultVoiceOption: 'Default voice',
  savedVoiceOption: (voiceId) => `${voiceId} (saved, not listed)`,
  applyAccountDefaultsCta: 'Use account defaults',
  applyingAccountDefaults: 'Applying…',
  accountDefaultsApplied: 'Applied account default models to empty slots.',
  accountDefaultsApplyFailed: 'Could not apply account default models. Please try again.',
  savingModel: 'Updating model…',
  savedAwaitingStatus: 'Saved. Waiting for the current model status.',
  refineModelSearch: 'Search by name to see more matching models.',
  blockedModel: 'Unavailable for this capability',
  modelSaved: 'Model updated',
  modelSaveFailed: 'Could not switch model. Please try again.',
  modelRevisionConflict: 'Model settings changed elsewhere. Check the current selection before trying again.',
  verifiedLabel: 'VERIFIED',
  unverifiedLabel: 'UNVERIFIED',
  sourceLabels: {
    local: 'Local',
    external: 'External service',
    cloud: 'Cloud',
    unset: 'Not set',
  },
  technicalDetails: 'Technical details',
  copyDiagnostics: 'Copy diagnostics',
  copiedDiagnostics: 'Copied',
};

const ZH_COPY: NimiShellCopy = {
  brandLabel: 'Nimi',
  defaultAppName: '此应用',
  defaultPcName: '你的 Nimi 电脑',
  signInCta: '使用 Nimi 账号登录',
  signingIn: '正在登录…',
  signOut: '退出登录',
  cancelSignIn: '取消登录',
  openNimiHome: '打开 Nimi Home Web',
  manageAccountInHome: '在 Nimi Home 管理账号',
  connectPcCta: '连接我的 Nimi 电脑',
  connectingPc: '正在连接你的 Nimi 电脑…',
  disconnect: '断开连接',
  retryNow: '立即重试',
  checkAgain: '重新检查',
  cancel: '取消',
  close: '关闭',
  checkingAccount: '正在检查 Nimi 账号…',
  signedOutSubtitle: (appName) => `登录你的 Nimi 账号，即可使用你自己的 AI 模型与个人空间来运行 ${appName}。`,
  signedInLabel: '已登录 Nimi',
  centerTitle: 'Nimi Center',
  overviewHeading: '概览',
  connectionAndAccessHeading: '连接与权限',
  accountHeading: '账号与连接',
  backToModels: '返回 AI 模型',
  backToApp: '返回应用',
  currentAppLabel: '当前应用',
  openNimiHomeDesktop: '打开 Nimi Home',
  manageConnectionsInHome: '在 Home 管理连接与访问',
  openConnectionsFailed: '未能打开此页。请在 Nimi Home 中选择“连接与接入”。',
  connectionOptionsAriaLabel: (device, status) => `${device}，${status}，连接选项`,
  checkConnection: '检查连接',
  checkingConnection: '检查中…',
  connectionHealthyNotice: '连接正常。',
  localHostConnectionNote: '由本机 Nimi Home 提供当前会话',
  remoteHostConnectionNote: '通过加密通道直连这台 Nimi 电脑',
  disconnectThisApp: '断开此应用连接',
  disconnectConfirmTitle: '断开此应用的电脑连接？',
  disconnectConfirmBody: (appName, pcName) => `仅断开「${appName}」与「${pcName}」的连接，账号仍保持登录，其他应用不受影响。`,
  disconnectConfirmWarning: '应用内的本地草稿会安全保留，但断开后暂无法提交新请求。',
  confirmDisconnectCta: '确认断开',
  signOutConfirmTitle: '退出当前应用？',
  signOutConfirmBody: (appName) => `你将退出「${appName}」并结束当前连接。其他应用的登录状态不变。`,
  confirmSignOutCta: '退出登录',
  currentAccountRole: '当前账号',
  accessScopeLabel: '权限范围',
  accessScopeTitle: (appName) => `${appName} · 当前会话权限`,
  accessScopePledge: '本应用无法读取你的云端 API 密钥、账号密码或其他应用的私有数据。',
  accessScopeModelsTitle: 'AI 模型调用',
  accessScopeModelsDesc: '可向你选择的本地模型、外部服务或云端模型发送请求。应用看不到你的 API 密钥。',
  accessScopeAgentsViewTitle: '本地伙伴查看',
  accessScopeAgentsViewDesc: '在当前会话中访问你电脑上可见的本地伙伴。',
  accessScopeAgentsManageTitle: '本地伙伴管理',
  accessScopeAgentsManageDesc: '调整伙伴外观、行为、记忆与全账号共享伙伴模型。',
  accessScopeTunnelTitle: '远程电脑应用连接',
  accessScopeTunnelDesc: '经你确认后直连这台 Nimi 电脑上的应用服务。',
  accessScopeStorageTitle: '独立应用存储',
  accessScopeStorageDesc: '此应用的数据与其他应用相互隔离。',
  overviewAllReady: '全部可运行',
  overviewConfiguredCount: (ready, total) => `已可运行 ${ready}/${total}`,
  overviewPendingCount: (count) => `${count} 项待配置`,
  overviewBlockedCount: (count) => `${count} 项受阻`,
  overviewTabAttentionLabel: (count) => `${count} 项待处理`,
  searchCapabilitiesPlaceholder: '搜索能力…',
  noCapabilityMatches: '没有匹配的能力。',
  selectCapabilityLabel: '当前能力',
  slotPostureReady: '可运行',
  slotPostureUnset: '待配置',
  slotPostureBlocked: '配置受阻',
  overviewSlotBlockedTitle: (slotLabel) => `${slotLabel}：当前不可运行`,
  overviewSlotBlockedBody: '当前选择的模型在这台电脑上暂不可用，请更换其他模型或前往 Nimi Home 检查设置。',
  changeModelCta: '更换模型',
  openPartnersCardHint: '查看或管理此应用可见的本地伙伴。',
  openPartnersCta: '查看伙伴',
  cloudPrivacyCostNotice: '运行时，输入可能会发送到设备以外。云服务商可能按用量收取费用。',
  ambientAuthorizedPrefix: '已授权：',
  clearModelConfirmTitle: (slotLabel) => `清除「${slotLabel}」的模型选择？`,
  clearModelConfirmBody: '仅移除当前项的模型选择，应用内的其余设置将保持不变。',
  confirmClearCta: '清除选择',
  partnerDetails: '在 Nimi Home 中管理伙伴的外观、模型和行为。',
  agentsHeading: '本地伙伴',
  openPartnersInHome: '在 Nimi Home 查看伙伴',
  managePartner: '在 Home 管理',
  noPartners: '这台电脑上还没有可用伙伴。',
  partnersUnavailable: '当前连接下无法选择伙伴。',
  agentsLoading: '正在加载伙伴…',
  agentLoadFailed: '未能加载伙伴设置。请先返回应用保存当前工作，再重新加载应用。',
  reloadApp: '重新加载应用',
  agentReadFailed: '未能加载伙伴，请检查电脑连接。',
  sectionUnavailable: '当前会话无法使用此设置。',
  partnerScope: '前往电脑端 Nimi Home 管理伙伴。',
  onboardingStep1: '1. 登录 Nimi 账号',
  onboardingStep2: '2. 连接你的 Nimi 电脑',
  onboardingStep3: (appName) => `3. 使用 ${appName}`,
  gateTunnelBadge: '运行在你的 Nimi 电脑',
  gateHighlightsHeading: '核心能力',
  gateDirectValueProp: '可选择本地模型、外部服务或云端模型。API 密钥不向应用公开，应用间共享数据需要授权。',
  gateTunnelValueProp: '通过加密通道直连你的电脑。使用外部服务或云端模型时，输入可能会发送到电脑以外。',
  promptSignInFeature: (feature) => `使用「${feature}」需要先登录并连接你的 Nimi 电脑。`,
  promptSignInModelFeature: (feature) => `为「${feature}」选择模型需要先登录并连接你的 Nimi 电脑。`,
  promptSignInAction: {
    ai: '使用 AI 功能需要先登录并连接你的 Nimi 电脑。',
    storage: '保存到你的 Nimi 电脑需要先登录并连接你的 Nimi 电脑。',
    models: '选择 AI 模型需要先登录并连接你的 Nimi 电脑。',
    partners: '使用本地伙伴需要先登录并连接你的 Nimi 电脑。',
    default: '请先登录并连接你的 Nimi 电脑以继续。',
  },
  promptConnectFeature: (feature) => `使用「${feature}」需要先连接你的 Nimi 电脑。`,
  promptConnectModelFeature: (feature) => `为「${feature}」选择模型需要先连接你的 Nimi 电脑。`,
  promptConnectAction: {
    ai: '使用 AI 功能需要先连接你的 Nimi 电脑。',
    storage: '保存到你的 Nimi 电脑需要先连接你的 Nimi 电脑。',
    models: '选择 AI 模型需要先连接你的 Nimi 电脑。',
    partners: '使用本地伙伴需要先连接你的 Nimi 电脑。',
    default: '请先连接你的 Nimi 电脑以继续。',
  },
  promptConnectingFeature: (feature) => `正在连接你的 Nimi 电脑以使用「${feature}」…`,
  promptConnectingDefault: '正在连接你的 Nimi 电脑以继续…',
  promptRevokedFeature: (feature) => `恢复此应用的连接权限后即可使用「${feature}」。`,
  promptRevokedDefault: '恢复此应用的连接权限后即可继续。',
  promptSlotUnsetFeature: (feature) => `使用「${feature}」前，请先在下方选择一个模型。`,
  promptSlotUnsetSlot: (slotLabel) => `请先在下方为「${slotLabel}」选择一个模型。`,
  promptSlotBlockedFeature: (feature) => `「${feature}」当前所选模型暂不可用，请更换其他模型后继续。`,
  promptSlotBlockedSlot: (slotLabel) => `「${slotLabel}」当前所选模型暂不可用，请更换其他模型后继续。`,
  destinationNotice: '将前往 Nimi 官方网站确认身份。',
  localDestinationNotice: '下一步将确认这台电脑上登录 Nimi Home 的账号。',
  aboutApp: '查看应用介绍',
  learnNimi: '了解 Nimi',
  unboundTitle: '请先绑定你的 Nimi 电脑',
  unboundSubtitle: '当前账号尚未绑定 Nimi 电脑。绑定后可使用 AI 功能并访问你的工作区。',
  unboundStep1: '在你的电脑上打开 Nimi Home。',
  unboundStep2: '按照页面指引在账号设置中完成 Nimi 电脑绑定。',
  unboundStep3: '回到此页面点击“重新检查”。',
  openPcSetup: '前往电脑绑定页面',
  waitingForPcTitle: (pcName) => `正在连接 ${pcName}…`,
  waitingForPcSubtitle: (pcName, appName) =>
    `正在自动与 ${pcName} 建立连接以启动 ${appName}，无需在电脑端手动确认。`,
  awaitingApprovalTitle: (pcName) => `请在 ${pcName} 的 Nimi Home 上确认`,
  awaitingApprovalSubtitle: (pcName, appName) =>
    `请在 ${pcName} 的 Nimi Home 中查看并确认 ${appName} 的连接请求。`,
  pcOfflineTitle: (pcName) => `${pcName} 当前离线或正在休眠`,
  pcOfflineSubtitle: (pcName, action) =>
    `请确保 ${pcName} 已开机、已联网并正在运行 Nimi Home，然后点击“${action}”。`,
  pcCheckingTitle: '正在确认 Nimi 电脑状态',
  connectionDetailsMissing: '应用未能读取连接信息。请检查 Nimi Home 和此应用是否有更新，然后重新连接。',
  pcCheckingSubtitle: '暂时无法确认你的 Nimi 电脑是否在线，请稍后重试。',
  pcAppStoppedTitle: (appName) => `${appName} 尚未在你的电脑上运行`,
  pcAppStoppedWakeEnabled: (appName, pcName) =>
    `${appName} 已安装在 ${pcName} 上，你可以点击下方按钮远程启动。`,
  pcAppStoppedWakeDisabled: (appName, pcName) =>
    `${appName} 当前未开启远程启动。请直接在 ${pcName} 上打开 ${appName}，或在 Nimi Home 中开启远程启动。`,
  pcAppStoppedHomeUnavailable: (appName, pcName) =>
    `${pcName} 上的 Nimi Home 当前未打开，无法远程启动 ${appName}。请直接在电脑上启动后再检查。`,
  pcAppWakeFailed: (appName, pcName) =>
    `未能在 ${pcName} 上启动 ${appName}。请重试，或直接在电脑上打开 ${appName}。`,
  tunnelUnavailableTitle: (appName) => `${appName} 暂时不可用`,
  tunnelUnavailableSubtitle: (appName, pcName) =>
    `请确认 ${appName} 已在 ${pcName} 上运行，然后重新检查。`,
  startAppOnPcCta: (appName) => `在我的电脑上启动 ${appName}`,
  wakingAppOnPc: (appName) => `正在你的电脑上启动 ${appName}…`,
  accessPausedTitle: '此应用的连接已在电脑端暂停',
  accessPausedSubtitle: '请在 Nimi Home 或账号设备设置中恢复此应用的连接权限，然后再试。',
  accessDeniedTitle: '此应用暂未获准连接',
  accessDeniedSubtitle: '请在电脑上的 Nimi Home 中检查此应用的访问权限设置。',
  accountUnavailableTitle: '暂时无法确认你的 Nimi 账号',
  accountUnavailableSubtitle: '请检查 Nimi Home 状态后再重试。',
  sessionRevokedTitle: '会话已结束',
  sessionRevokedSubtitle: '为保护隐私，当前连接已关闭。重新登录即可继续使用。',
  retryEndSession: '重试退出登录',
  reconnectingBanner: (pcName) => `正在重新连接 ${pcName}… 你的草稿已安全保留，暂不可发送。`,
  disconnectedDraftBanner: (pcName) => `已与 ${pcName} 断开连接。你的草稿已安全保留，重连后可继续发送。`,
  statusConnected: '电脑已连接',
  statusConnecting: '正在连接…',
  statusReconnecting: '正在重连…',
  statusDisconnected: '电脑未连接',
  statusSignedOut: '使用 Nimi 登录',
  dockAriaLabel: (statusLabel) => `Nimi Center · ${statusLabel}`,
  myPcStatusHeading: '我的 Nimi 电脑',
  aiModelsHeading: 'AI 模型',
  dockTitle: (statusLabel) => `${statusLabel} · 可拖拽吸边，点击打开 Nimi Center`,
  unsetSlotsBadgeLabel: (count) => `${count} 个模型槽位未配置`,
  viewDeviceStatus: '查看电脑状态',
  noModelSelected: '选择模型',
  selectModelCta: '选择模型',
  searchModelsPlaceholder: '搜索模型…',
  reasoning: {
    title: '思考强度',
    hint: '强度越高，可能耗时越长、消耗更多 token。',
    unavailable: '当前模型不支持已保存的设置。请选择其他档位或恢复模型默认。',
    levels: { default: '模型默认', disabled: '关闭', 'model-default': '开启', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', maximum: '最高' },
  },
  cloudModelSources: { discovered: '实时发现', direct: '手动输入' },
  currentModel: '当前模型',
  clearModel: '清除选择',
  clearModelFailed: '未能清除当前模型选择，请重试。',
  unconfigured: '未配置',
  availableModels: '可用模型',
  cloudConnection: '云连接',
  chooseCloudConnection: '选择连接',
  refreshCloudModels: '刷新模型',
  refreshingCloudModels: '正在刷新…',
  cloudModelsRefreshed: '模型列表已刷新。',
  cloudRefreshFailed: '刷新失败，已保留之前的模型列表。',
  cloudOptionsFailed: '部分云模型未能加载。',
  enterModelId: '输入模型 ID',
  modelId: '模型 ID',
  modelProtocol: '高级选项 · 调用协议',
  autoProtocol: '自动选择',
  saveModel: '保存模型',
  directModelInvalid: '请检查模型 ID 和 Nimi Home 中的连接配置。',
  cloudBindingRequired: '请先在 Nimi Home 中配置这个模型的部署或调用 ID。',
  noModelMatches: '没有匹配的模型。',
  loadingModels: '正在加载可用模型…',
  noModelsAvailable: '当前暂无可用模型，请先在 Nimi Home 中添加模型。',
  localOnlyBadge: '仅限本机',
  currentMachineLocalOption: '使用电脑当前本地模型',
  currentMachineLocalHint: '直接使用你的 Nimi 电脑本地模型，不会修改电脑端全局模型配置。',
  voiceSectionLabel: '音色',
  defaultVoiceOption: '默认音色',
  savedVoiceOption: (voiceId) => `${voiceId}（已保存，当前列表未显示）`,
  applyAccountDefaultsCta: '补齐默认模型',
  applyingAccountDefaults: '正在补齐…',
  accountDefaultsApplied: '已为未配置槽位应用账号默认模型。',
  accountDefaultsApplyFailed: '应用账号默认模型失败，请稍后重试。',
  savingModel: '正在切换模型…',
  savedAwaitingStatus: '设置已保存，正在等待模型状态。',
  refineModelSearch: '按名称搜索可查看更多匹配的模型。',
  blockedModel: '此模型暂时无法用于本项能力',
  modelSaved: '已切换模型',
  modelSaveFailed: '切换模型失败，请稍后重试。',
  modelRevisionConflict: '模型配置已在其他位置更新，请核对当前选择后再试。',
  verifiedLabel: '已验证',
  unverifiedLabel: '未验证',
  sourceLabels: {
    local: '本地',
    external: '外部服务',
    cloud: '云端',
    unset: '未配置',
  },
  technicalDetails: '技术详情',
  copyDiagnostics: '复制诊断信息',
  copiedDiagnostics: '已复制',
};

export const NIMI_SHELL_COPY: Readonly<Record<NimiShellLocale, NimiShellCopy>> = {
  en: EN_COPY,
  zh: ZH_COPY,
};

export function normalizeShellLocale(value: string | null | undefined): NimiShellLocale | null {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')) {
    return 'zh';
  }
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
    return 'en';
  }
  return null;
}

export function detectShellLocale(options?: {
  readonly search?: string;
  readonly htmlLang?: string | null;
  readonly navigatorLanguage?: string | null;
}): NimiShellLocale {
  const search = options?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  if (search) {
    try {
      const queryLang = normalizeShellLocale(new URLSearchParams(search).get('lang'));
      if (queryLang) return queryLang;
    } catch {
      // Ignore malformed query strings.
    }
  }

  const htmlLang = options?.htmlLang !== undefined
    ? options.htmlLang
    : (typeof document !== 'undefined' ? document.documentElement?.getAttribute('lang') : null);
  const resolvedHtml = normalizeShellLocale(htmlLang);
  if (resolvedHtml) return resolvedHtml;

  const navLang = options?.navigatorLanguage !== undefined
    ? options.navigatorLanguage
    : (typeof navigator !== 'undefined' ? navigator.language : null);
  return normalizeShellLocale(navLang) ?? 'en';
}

export function getShellCopy(locale: NimiShellLocale): NimiShellCopy {
  return NIMI_SHELL_COPY[locale] ?? EN_COPY;
}

/** Forbidden engineering jargon that must NEVER appear in primary visible shell UI text. */
export const FORBIDDEN_PRIMARY_UI_JARGON = [
  'Runtime',
  'Realm',
  'PKCE',
  'Source revision',
  'Context ID',
  'Cloud Connector',
  'External Executor',
  'Loadout',
] as const;
