import type { ModelConfigReasoningLevel } from '@nimiplatform/sdk/ai';
import type { NimiShellLocale, NimiShellSlotSource } from './types.js';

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
  readonly accountHeading: string;
  readonly backToModels: string;
  readonly partnerDetails: string;
  readonly agentsHeading: string;
  readonly openPartnersInHome: string;
  readonly managePartner: string;
  readonly noPartners: string;
  readonly partnersUnavailable: string;
  readonly agentsLoading: string;
  readonly agentLoadFailed: string;
  readonly agentReadFailed: string;
  readonly sectionUnavailable: string;
  readonly partnerScope: string;
  readonly onboardingStep1: string;
  readonly onboardingStep2: string;
  readonly onboardingStep3: (appName: string) => string;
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
  readonly pcOfflineSubtitle: (pcName: string) => string;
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
  readonly statusPillAriaLabel: (statusLabel: string) => string;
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
  accountHeading: 'Account & connection',
  backToModels: 'Back to AI models',
  partnerDetails: 'Manage appearance, models, and behavior in Nimi Home.',
  agentsHeading: 'Local agents',
  openPartnersInHome: 'View partners in Nimi Home',
  managePartner: 'Manage in Home',
  noPartners: 'No partners are available on this PC.',
  partnersUnavailable: 'Partner selection is unavailable for this connection.',
  agentsLoading: 'Loading partners…',
  agentLoadFailed: 'Could not load partner settings. Refresh the App to try again.',
  agentReadFailed: 'Could not load partners. Check your PC connection.',
  sectionUnavailable: 'This setting is unavailable in the current session.',
  partnerScope: 'Manage partners on your PC in Nimi Home.',
  onboardingStep1: '1. Sign in with Nimi',
  onboardingStep2: '2. Connect your Nimi PC',
  onboardingStep3: (appName) => `3. Use ${appName}`,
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
  pcOfflineSubtitle: (pcName) =>
    `Make sure ${pcName} is awake, connected to the internet, and running Nimi Home, then select Check again.`,
  pcCheckingTitle: 'Checking your Nimi PC',
  connectionDetailsMissing: 'This app couldn’t read the connection details. Check for updates to Nimi Home and this app, then reconnect.',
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
  statusPillAriaLabel: (statusLabel) => `Nimi account and PC status: ${statusLabel}`,
  myPcStatusHeading: 'My Nimi PC',
  aiModelsHeading: 'AI Models',
  dockTitle: (statusLabel) => `${statusLabel} · Drag to move, click to open Nimi`,
  unsetSlotsBadgeLabel: (count) => `${count} model slot${count === 1 ? '' : 's'} not configured`,
  viewDeviceStatus: 'Check PC status',
  noModelSelected: 'Choose model',
  selectModelCta: 'Select model',
  searchModelsPlaceholder: 'Search models…',
  reasoning: {
    title: 'Thinking effort',
    hint: 'Higher effort can take longer and use more tokens.',
    unavailable: 'This model can’t use the saved setting. Choose another level or restore the model default.',
    levels: { default: 'Model default', disabled: 'Off', 'model-default': 'On', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', maximum: 'Maximum' },
  },
  cloudModelSources: { discovered: 'Live', direct: 'Custom' },
  currentModel: 'Current model',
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
  cloudBindingRequired: 'Set up this model’s deployment or invocation ID in Nimi Home first.',
  noModelMatches: 'No matching models.',
  loadingModels: 'Loading available models…',
  noModelsAvailable: 'No models are available for this slot yet. Configure models in Nimi Home.',
  localOnlyBadge: 'On-device only',
  currentMachineLocalOption: 'Use this PC’s active local model',
  currentMachineLocalHint: 'Runs directly on your Nimi PC without changing your PC model settings.',
  voiceSectionLabel: 'Voice',
  defaultVoiceOption: 'Default voice',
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
  modelRevisionConflict: 'Model settings changed elsewhere. Refreshed to latest; please try again.',
  verifiedLabel: 'VERIFIED',
  unverifiedLabel: 'UNVERIFIED',
  sourceLabels: {
    local: 'Local',
    'local-service': 'Local Service',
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
  accountHeading: '账号与连接',
  backToModels: '返回 AI 模型',
  partnerDetails: '在 Nimi Home 中管理伙伴的外观、模型和行为。',
  agentsHeading: '本地伙伴',
  openPartnersInHome: '在 Nimi Home 查看伙伴',
  managePartner: '在 Home 管理',
  noPartners: '这台电脑上还没有可用伙伴。',
  partnersUnavailable: '当前连接下无法选择伙伴。',
  agentsLoading: '正在加载伙伴…',
  agentLoadFailed: '未能载入伙伴设置，请刷新应用后重试。',
  agentReadFailed: '未能加载伙伴，请检查电脑连接。',
  sectionUnavailable: '当前会话无法使用此设置。',
  partnerScope: '前往电脑端 Nimi Home 管理伙伴。',
  onboardingStep1: '1. 登录 Nimi 账号',
  onboardingStep2: '2. 连接你的 Nimi 电脑',
  onboardingStep3: (appName) => `3. 使用 ${appName}`,
  destinationNotice: '将前往 Nimi 官方网站确认身份。',
  localDestinationNotice: '下一步将确认这台电脑上登录 Nimi Home 的账号。',
  aboutApp: '查看应用介绍',
  learnNimi: '了解 Nimi',
  unboundTitle: '请先绑定你的 Nimi 电脑',
  unboundSubtitle: '当前账号尚未绑定 Nimi 电脑。完成绑定后即可使用本地与云端 AI 模型。',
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
  pcOfflineSubtitle: (pcName) =>
    `请确保 ${pcName} 已开机、已联网并正在运行 Nimi Home，然后点击“重新检查”。`,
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
  statusPillAriaLabel: (statusLabel) => `Nimi 账号与电脑状态：${statusLabel}`,
  myPcStatusHeading: '我的 Nimi 电脑',
  aiModelsHeading: 'AI 模型',
  dockTitle: (statusLabel) => `${statusLabel} · 可拖拽吸边，点击打开 Nimi`,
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
  modelRevisionConflict: '模型配置已在其他位置更新，已刷新为最新状态，请重试。',
  verifiedLabel: '已验证',
  unverifiedLabel: '未验证',
  sourceLabels: {
    local: '本地',
    'local-service': '本机服务',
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
