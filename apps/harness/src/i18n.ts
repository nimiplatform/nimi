import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  readNimiHostLocale,
  resolveNimiStartupLocale,
  type NimiHostLocaleSource,
} from '@nimiplatform/sdk/app';
import { getShellHostLocale } from '@nimiplatform/kit/shell/renderer/bridge';

export const SUPPORTED_LOCALES = ['en', 'zh'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_STORAGE_KEY = 'nimi-harness:locale';

const DEFAULT_HOST_LOCALE_SOURCE: NimiHostLocaleSource = {
  getLocale: getShellHostLocale,
};

const en = {
  // App & Shell
  'app.name': 'Nimi Harness',
  'app.account': 'Nimi account',
  'app.conversations': 'Conversations',
  'app.modelsAccess': 'Models & access',
  'app.backToWorkspace': 'Back to workspace',
  'app.refreshAccess': 'Refresh access',
  'app.openHomeSettings': 'Open App settings in Home',
  'app.openHome': 'Open Nimi Home',
  'app.connectedToNimi': 'Connected to Nimi',
  'app.runtimeStatus.connected': 'Connected to Nimi',
  'app.runtimeStatus.connecting': 'Connecting…',
  'app.runtimeStatus.recovering': 'Reconnecting…',
  'app.runtimeStatus.disconnected': 'Disconnected',
  'app.runtimeStatus.unavailable': 'Runtime unavailable',
  'app.theme.system': 'System',
  'app.theme.light': 'Light',
  'app.theme.dark': 'Dark',
  'app.theme.label': 'Theme',
  'app.language.label': 'Language',

  // Sidebar
  'sidebar.title': 'Sessions',
  'sidebar.firstSession': 'First session',
  'sidebar.newSession': 'New session',
  'sidebar.newSessionWithModel': 'More new session options',
  'sidebar.newSessionInFolder': 'New session in local folder…',
  'sidebar.startWith': 'Start with {name}',
  'sidebar.searchPlaceholder': 'Search sessions…',
  'sidebar.clearSearch': 'Clear search',
  'sidebar.partnerFilterAll': 'All partners',
  'sidebar.partnerFilterLabel': 'Filter by partner',
  'sidebar.importHomeChat': 'Import Home Chat…',
  'sidebar.importHomeHint': 'Import a conversation exported from Nimi Home. Its draft stays unsent.',
  'sidebar.pinned': 'Pinned',
  'sidebar.recent': 'Recent',
  'sidebar.noMatches': 'No matching sessions',
  'sidebar.pin': 'Pin session',
  'sidebar.unpin': 'Unpin session',
  'sidebar.rename': 'Rename',
  'sidebar.exportMarkdown': 'Export Markdown',
  'sidebar.delete': 'Delete session',
  'sidebar.deleteConfirm': 'Delete "{title}"? Sandboxed files for this session will be removed. Bound local folders are never deleted.',
  'sidebar.status.running': 'Running',
  'sidebar.status.waiting': 'Approval needed',
  'sidebar.status.error': 'Needs attention',
  'sidebar.status.idle': 'Idle',
  'sidebar.time.justNow': 'Just now',
  'sidebar.time.minutesAgo': '{n}m ago',
  'sidebar.time.hoursAgo': '{n}h ago',
  'sidebar.time.daysAgo': '{n}d ago',

  // Top Bar & Workspace
  'workspace.sandbox': 'Session folder',
  'workspace.sandboxFull': 'Default session folder',
  'workspace.localFolder': 'Local folder',
  'workspace.bindFolder': 'Bind local folder…',
  'workspace.switchFolder': 'Switch local folder…',
  'workspace.resetSandbox': 'Use default session folder',
  'workspace.revealFolder': 'Reveal in folder',
  'workspace.stopBeforeSwitch': 'Stop the active task before changing the workspace folder.',
  'workspace.currentPath': 'Working directory',
  'workspace.renamePlaceholder': 'Session name',
  'workspace.inspectorToggle': 'Inspector',
  'workspace.contextPill': '{used} tokens',
  'workspace.viewSwitch': 'Switch view',
  'workspace.viewMatters': 'Tasks & deliverables',
  'workspace.viewWorkspace': 'Project workspace',
  'workspace.snapshotsRegion': 'Pre-write file backups',
  'workspace.snapshotsLabel': 'Recent pre-write backups (typed file edits only):',
  'workspace.snapshotRestored': 'Restored {path}',
  'workspace.snapshotRestore': 'Restore before edit ({path})',

  // Permission Modes
  'permission.label': 'Permissions',
  'permission.strict': 'Strict',
  'permission.strictDesc': 'Auto-approves read & search only. Asks before edits, shell commands, web fetch, or integrations.',
  'permission.workspaceEdit': 'Auto-Edit',
  'permission.workspaceEditDesc': 'Auto-approves normal file writes & edits inside this workspace. Still requires initial approval (optionally remembered for the session) for control-plane files (.git/**, package.json, build/test configs, scripts), and one-time approval for shell commands, external paths, and integrations.',
  'permission.planReadonly': 'Plan Only',
  'permission.planReadonlyDesc': 'Read-only planning mode. Blocks file modifications, shell commands, and write integrations.',

  // Transcript
  'transcript.emptyTitle': 'What would you like to work on?',
  'transcript.emptySubtitle': 'Bind a local project folder, drop files into the composer, or ask Nimi Harness to read, edit, search, and run tools.',
  'transcript.bindFolderCta': 'Choose local folder',
  'transcript.switchFolderCta': 'Switch folder',
  'transcript.workspaceBoundLabel': 'Working in {name}',
  'transcript.workspaceSandboxLabel': 'Working in the default session folder',
  'transcript.starter.summarize.title': 'Explore workspace',
  'transcript.starter.summarize.desc': 'Scan files and summarize structure & next steps',
  'transcript.starter.summarize.prompt': 'Inspect the files in the current workspace, summarize the project structure, and highlight any obvious issues or next steps.',
  'transcript.starter.review.title': 'Review & refine',
  'transcript.starter.review.desc': 'Check recent work for bugs and clarity',
  'transcript.starter.review.prompt': 'Review the current files for correctness, edge cases, and readability, then propose concrete improvements before editing.',
  'transcript.starter.doc.title': 'Draft a handoff note',
  'transcript.starter.doc.desc': 'Turn materials into a clear structured brief',
  'transcript.starter.doc.prompt': 'Read the files in this workspace and draft a concise, structured handoff summary with key decisions and action items.',
  'transcript.you': 'You',
  'transcript.assistant': 'Nimi Harness',
  'transcript.thinking': 'Thought process',
  'transcript.thinkingStream': 'Thinking…',
  'transcript.thinkingRedacted': 'Reasoning enabled',
  'transcript.stepsCount': '{count} step(s)',
  'transcript.copiedFromHome': 'Copied from Nimi Home',
  'transcript.continuedInHarness': 'Continued in Nimi Harness',
  'transcript.jumpLatest': 'Jump to latest',
  'transcript.openingSession': 'Opening session…',
  'transcript.openFile': 'Open',
  'transcript.inspectFile': 'Inspect',
  'transcript.viewOutput': 'Output',
  'transcript.viewValidation': 'View validation feedback',
  'transcript.interruptedHint': 'Check the workspace before allowing this action again.',
  'transcript.feedbackLabel': 'Review feedback',
  'transcript.toolStatus.running': 'Running',
  'transcript.toolStatus.waiting': 'Approval needed',
  'transcript.toolStatus.done': 'Done',
  'transcript.toolStatus.error': 'Failed',
  'transcript.toolStatus.changesRequested': 'Changes requested',
  'transcript.toolStatus.declined': 'Declined',
  'transcript.toolStatus.readonlyBlocked': 'Read-only blocked',
  'transcript.toolStatus.expired': 'Timed out',
  'transcript.toolFailure.invalid-arguments': 'Invalid arguments',
  'transcript.toolFailure.blocked': 'Blocked',
  'transcript.toolFailure.interrupted': 'Uncertain outcome',
  'transcript.toolFailure.other': 'Failed',

  // Decisions / Approval
  'decision.badge': 'Approval required',
  'decision.writeTitle': 'Write file',
  'decision.editTitle': 'Edit file',
  'decision.shellTitle': 'Run shell command',
  'decision.webFetchTitle': 'Fetch web URL',
  'decision.webFetchLocalTitle': 'Fetch localhost URL',
  'decision.webFetchLocalRedirectTitle': 'Allow redirect to localhost',
  'decision.webFetchPrivateTitle': 'Fetch private network URL',
  'decision.webFetchPrivateRedirectTitle': 'Allow redirect to private network',
  'decision.loopbackBadge': 'LOCALHOST',
  'decision.privateLanBadge': 'PRIVATE LAN',
  'decision.redirectBadge': 'REDIRECT',
  'decision.webFetchLocalWarning': 'Localhost access: this request targets a local loopback service on your computer. Approval applies once to this exact destination only.',
  'decision.webFetchLocalRedirectWarning': 'Redirect to localhost: the remote server redirected this fetch to a local loopback service on your computer. Approval applies once to this exact destination only.',
  'decision.webFetchPrivateWarning': 'Private network access: this request targets a private LAN address. Approval applies once to this exact destination only.',
  'decision.webFetchPrivateRedirectWarning': 'Redirect to private network: the server redirected this fetch to a private LAN address. Approval applies once to this exact destination only.',
  'decision.transcribeTitle': 'Transcribe audio recording',
  'decision.shareTitle': 'Share result file',
  'decision.integrationTitle': 'Run Nimi Integration',
  'decision.genericTitle': 'Allow {name}?',
  'decision.writeWarning': 'Existing contents at this path will be replaced.',
  'decision.emptyFile': 'Write an empty file.',
  'decision.replacements': '{count} replacement(s)',
  'decision.allowOnce': 'Allow once',
  'decision.allowSession': 'Allow for session',
  'decision.requestChanges': 'Request changes',
  'decision.decline': 'Decline',
  'decision.feedbackPrompt': 'What should the assistant change?',
  'decision.feedbackPlaceholder': 'Describe the change you want before declining…',
  'decision.sendFeedback': 'Decline & send feedback',
  'decision.cancel': 'Cancel',
  'decision.fullArgs': 'Full arguments',
  'decision.readBadge': 'READ',
  'decision.writeBadge': 'WRITE',
  'decision.controlPlaneWarning': 'Control-plane file protection: modifying build, script, or Git config files requires explicit approval (can be allowed for the current session).',
  'decision.freeShellWarning': 'Security notice: approved commands run under your OS user account (inheriting your toolchain environment with a secret denylist and .env credential redaction) and permit single-use approval only.',
  'decision.recentAiEditedLabel': 'Files recently edited by AI in this session: ',

  // Model & Reasoning & Conflict
  'model.choose': 'Choose model',
  'model.configuration': 'Model configuration',
  'model.searchPlaceholder': 'Search models, connectors, or configs…',
  'model.filter.all': 'All',
  'model.filter.cloud': 'Cloud',
  'model.filter.local': 'Local',
  'model.filter.saved': 'Saved',
  'model.group.saved': 'Saved configs',
  'model.group.local': 'On-device (Local)',
  'model.group.cloud': 'Cloud · {name}',
  'model.badge.local': 'Local',
  'model.badge.cloud': 'Cloud',
  'model.badge.notSet': 'Not set',
  'model.localUnconfigured': 'Configure on-device model in Nimi Home',
  'model.emptySearch': 'No matching models.',
  'model.loadingRoutes': 'Loading Cloud & Local models…',
  'model.reasoning': 'Reasoning effort',
  'model.reasoning.default': 'Default',
  'model.reasoning.off': 'Off',
  'model.reasoning.model-default': 'On',
  'model.reasoning.minimal': 'Minimal',
  'model.reasoning.low': 'Low',
  'model.reasoning.medium': 'Medium',
  'model.reasoning.high': 'High',
  'model.reasoning.xhigh': 'Extra high',
  'model.reasoning.maximum': 'Maximum',
  'model.conflictTitle': 'Model configuration updated',
  'model.invalidPartnerConfig': 'Check your partner’s text model in Nimi Home, then send the task again.',
  'model.conflictMessage': 'The AI configuration for this session changed in Nimi Home. Adopt the latest model configuration to continue with your full history preserved.',
  'model.adoptUpdated': 'Adopt updated model',
  'model.missingMessage': 'Choose an available text model to continue this conversation.',
  'model.openSettings': 'Models & access',
  'model.stopBeforeSwitch': 'Stop the active task before switching models.',
  'partner.missingTitle': 'No local partner ready',
  'partner.missingMessage': 'Add or authorize a local partner in Nimi Home before sending tasks.',
  'partner.manageInHome': 'Manage Partners in Home',
  'partner.noneReady': 'No partner ready',

  // Composer & Status
  'composer.placeholder': 'Ask a question, describe a task, or drop files…',
  'composer.placeholderQueue': 'Add a follow-up to queue…',
  'composer.hint': 'Enter to send · Shift+Enter for newline · Drop files to attach',
  'composer.attach': 'Attach files',
  'composer.send': 'Send',
  'composer.queue': 'Queue follow-up',
  'composer.importing': 'Copying files to workspace…',
  'composer.editLast': 'Edit last message',
  'composer.working': 'Working…',
  'composer.waitingDecision': 'Waiting for your approval',
  'composer.pausedClosed': 'Paused since this session closed',
  'composer.stopped': 'Task stopped. You can inspect files or send a new message.',
  'composer.resume': 'Resume',
  'composer.stop': 'Stop',
  'composer.queuedCount': '{count} queued follow-up(s)',
  'composer.removeQueued': 'Remove',
  'composer.queuedRunningHint': 'Stopping this task also withdraws queued follow-ups.',
  'composer.queuedIdleHint': 'Queued follow-ups will be included with your next message.',
  'composer.attachedFiles': 'Attached files',

  // Inspector Drawer
  'inspector.region': 'Inspector',
  'inspector.tabsLabel': 'Inspector tabs',
  'inspector.files': 'Files',
  'inspector.session': 'Session',
  'inspector.integrations': 'Integrations',
  'inspector.refresh': 'Refresh',
  'inspector.close': 'Close inspector',
  'inspector.backFolder': 'Up one folder',
  'inspector.emptyFolder': 'No files in this folder.',
  'inspector.moreFiles': 'Load more files',
  'inspector.attachDraft': 'Attach to draft',
  'inspector.attachedDraft': 'Attached',
  'inspector.retryAttach': 'Retry attach',
  'inspector.fitImage': 'Fit image',
  'inspector.actualSize': 'Actual size',
  'inspector.showInFolder': 'Show in folder',
  'inspector.imageError': 'This image could not be displayed. Open it from its folder to inspect.',
  'inspector.binaryHint': 'Open this file in its folder to view it.',
  'inspector.pageOf': 'Page {page} of {pages}',
  'inspector.first': 'First',
  'inspector.prev': 'Previous',
  'inspector.next': 'Next',
  'inspector.last': 'Last',

  // Session & Presets tab
  'settings.usageTitle': 'Context & token usage',
  'settings.usageStats': '{input} in · {output} out',
  'settings.usageWindow': '{used} / {total} tokens',
  'settings.usageNone': 'No token usage reported yet for this session.',
  'settings.instructionsTitle': 'Session instructions',
  'settings.instructionsPlaceholder': 'Guide how the assistant works in this session (e.g. coding style, constraints)…',
  'settings.instructionsHint': 'Applies to future turns in this session. Clear to restore default.',
  'settings.instructionsRunning': 'Finish or stop the current task to edit instructions.',
  'settings.saveInstructions': 'Save instructions',
  'settings.saved': 'Saved',
  'settings.presetsTitle': 'Saved instruction presets',
  'settings.presetsEmpty': 'No saved presets yet. Save current instructions as a reusable preset.',
  'settings.presetNamePlaceholder': 'Preset name (e.g. Code Reviewer)',
  'settings.saveAsPreset': 'Save as preset',
  'settings.applyPreset': 'Apply',
  'settings.deletePreset': 'Delete',
  'settings.presetDeleted': 'Removed preset "{name}"',
  'settings.undo': 'Undo',
  'settings.allowlistTitle': 'Session tool allowlist',
  'settings.allowlistHint': 'Allowed for this session only; cleared on close.',

  // Integrations tab
  'integrations.title': 'Connected Home Integrations',
  'integrations.subtitle': 'External tools granted to Nimi Harness in Nimi Home.',
  'integrations.manageInHome': 'Manage in Nimi Home',
  'integrations.empty': 'No external integrations are granted to Nimi Harness yet.',
  'integrations.emptyHint': 'Grant read or write integrations in Nimi Home to let the agent query or act across your connected tools.',
  'integrations.online': 'Available',
  'integrations.offline': 'Unavailable',

  // Remote Companion UI
  'remote.title': 'Nimi Harness Remote',
  'remote.webDescription': 'Continue PC sessions, approve actions, and inspect workspace files from the browser.',
  'remote.sessions': 'PC Sessions',
  'remote.refresh': 'Refresh',
  'remote.newSession': 'New PC session',
  'remote.noProviders': 'No online PC Harness found. Open Nimi Harness on your PC and grant this device access in Nimi Home.',
  'remote.chooseProvider': 'PC Host',
  'remote.noListPerm': 'Allow this device to list sessions in your PC’s Nimi Home.',
  'remote.noSessions': 'No sessions on this PC yet.',
  'remote.loadMore': 'Load more',
  'remote.selectSession': 'Select a PC session to view its conversation, approve actions, or browse workspace files.',
  'remote.tabsLabel': 'Session views',
  'remote.tabChat': 'Chat',
  'remote.tabFiles': 'Files',
  'remote.backSessions': 'Sessions',
  'remote.loadOlder': 'Load earlier messages',
  'remote.emptyChat': 'No messages in this session yet. Send a task below to start on your PC.',
  'remote.sendPlaceholder': 'Send a message to your PC session…',
  'remote.attachFile': 'Attach file',
  'remote.uploading': 'Uploading {name}…',
  'remote.send': 'Send',
  'remote.stop': 'Stop',
  'remote.retrySend': 'Retry send',
  'remote.dismissNotice': 'Dismiss',
  'remote.sendUnknownOutcome': 'Connection dropped while sending. The PC may have already received this message — check the conversation after reconnecting before sending again.',
  'remote.decisionUnknownOutcome': 'Connection dropped while sending your decision. Check the approval status after reconnecting.',
  'remote.stage.idle': 'Ready',
  'remote.stage.queued': 'Queued',
  'remote.stage.placed': 'Received',
  'remote.stage.generating': 'Responding…',
  'remote.stage.waiting': 'Approval needed',
  'remote.stage.tools': 'Running tool',
  'remote.stage.done': 'Done',
  'remote.stage.unanswered': 'Ended without reply',
  'remote.connectingProgress': 'Connecting to PC…',
  'remote.disconnectedProgress': 'Reconnecting to PC…',
  'remote.reconnect': 'Reconnect',
  'remote.openOnPcDecision': 'This tool proposal is too large for remote preview. Open Nimi Harness on your PC to review and approve it.',
  'remote.checkDecision': 'Check approval',
  'remote.allowOnPc': 'Allow once',
  'remote.filesEmpty': 'No files in this folder.',
  'remote.download': 'Open / Download',
  'remote.downloading': 'Downloading…',
  'remote.saveFile': 'Save {name}',
  'remote.downloadById': 'Download by shared File ID',
  'remote.fileIdPlaceholder': 'Paste shared file UUID…',
  'remote.truncatedPreview': 'Showing first 64 KiB. Save the file for full contents.',
  'remote.truncatedStream': 'Showing latest 8,192 characters. Open PC for complete reply.',
} as const;

export type TranslationKey = keyof typeof en;

const zh: Record<TranslationKey, string> = {
  // App & Shell
  'app.name': 'Nimi Harness',
  'app.account': 'Nimi 账号',
  'app.conversations': '会话',
  'app.modelsAccess': '模型与权限',
  'app.backToWorkspace': '返回工作台',
  'app.refreshAccess': '刷新权限',
  'app.openHomeSettings': '在 Nimi Home 打开应用设置',
  'app.openHome': '打开 Nimi Home',
  'app.connectedToNimi': '已连接到 Nimi',
  'app.runtimeStatus.connected': '已连接到 Nimi',
  'app.runtimeStatus.connecting': '连接中…',
  'app.runtimeStatus.recovering': '正在重连…',
  'app.runtimeStatus.disconnected': '未连接',
  'app.runtimeStatus.unavailable': 'Runtime 不可用',
  'app.theme.system': '跟随系统',
  'app.theme.light': '浅色',
  'app.theme.dark': '深色',
  'app.theme.label': '主题',
  'app.language.label': '语言',

  // Sidebar
  'sidebar.title': '会话列表',
  'sidebar.firstSession': '首次会话',
  'sidebar.newSession': '新建会话',
  'sidebar.newSessionWithModel': '更多新建方式',
  'sidebar.newSessionInFolder': '在本地目录新建会话…',
  'sidebar.startWith': '使用 {name} 开始',
  'sidebar.searchPlaceholder': '搜索会话…',
  'sidebar.clearSearch': '清空搜索',
  'sidebar.partnerFilterAll': '全部伙伴',
  'sidebar.partnerFilterLabel': '按伙伴筛选',
  'sidebar.importHomeChat': '导入 Home 对话…',
  'sidebar.importHomeHint': '导入从 Nimi Home 导出的对话 JSON，草稿将保持未发送状态。',
  'sidebar.pinned': '已置顶',
  'sidebar.recent': '最近会话',
  'sidebar.noMatches': '没有匹配的会话',
  'sidebar.pin': '置顶会话',
  'sidebar.unpin': '取消置顶',
  'sidebar.rename': '重命名',
  'sidebar.exportMarkdown': '导出 Markdown',
  'sidebar.delete': '删除会话',
  'sidebar.deleteConfirm': '确认删除“{title}”？该会话的沙盒文件将被清理，绑定的本地目录不会被删除。',
  'sidebar.status.running': '运行中',
  'sidebar.status.waiting': '待审批',
  'sidebar.status.error': '需处理',
  'sidebar.status.idle': '空闲',
  'sidebar.time.justNow': '刚刚',
  'sidebar.time.minutesAgo': '{n}分钟前',
  'sidebar.time.hoursAgo': '{n}小时前',
  'sidebar.time.daysAgo': '{n}天前',

  // Top Bar & Workspace
  'workspace.sandbox': '会话目录',
  'workspace.sandboxFull': '默认会话目录',
  'workspace.localFolder': '本地目录',
  'workspace.bindFolder': '绑定本地目录…',
  'workspace.switchFolder': '切换本地目录…',
  'workspace.resetSandbox': '使用默认会话目录',
  'workspace.revealFolder': '在文件夹中显示',
  'workspace.stopBeforeSwitch': '请先停止当前任务再切换工作目录。',
  'workspace.currentPath': '当前工作目录',
  'workspace.renamePlaceholder': '会话名称',
  'workspace.inspectorToggle': '工作区面板',
  'workspace.contextPill': '{used} tokens',
  'workspace.viewSwitch': '视图切换',
  'workspace.viewMatters': '事项与交付',
  'workspace.viewWorkspace': '项目工作区',
  'workspace.snapshotsRegion': '类型化文件写前备份',
  'workspace.snapshotsLabel': '近期文件写入备份（仅限类型化文件改动）：',
  'workspace.snapshotRestored': '已恢复 {path}',
  'workspace.snapshotRestore': '恢复此次改动前的文件 ({path})',

  // Permission Modes
  'permission.label': '权限模式',
  'permission.strict': '严格审批',
  'permission.strictDesc': '仅自动允许读取与搜索；写入、编辑、命令、联网与集成均需审批。',
  'permission.workspaceEdit': '自动编辑',
  'permission.workspaceEditDesc': '自动允许工作区内普通文件的写入与编辑；控制面文件（.git/**、package.json、构建/测试配置、脚本）仍需首次审批（可在本会话内记住），终端命令、越界路径与集成仍需单次审批。',
  'permission.planReadonly': '只读规划',
  'permission.planReadonlyDesc': '只读分析模式；禁止写入文件、执行命令及写入类集成操作。',

  // Transcript
  'transcript.emptyTitle': '今天想一起完成什么？',
  'transcript.emptySubtitle': '绑定本地项目目录、拖入文件，或让 Nimi Harness 帮你阅读、搜索、编辑代码与运行工具。',
  'transcript.bindFolderCta': '选择本地目录',
  'transcript.switchFolderCta': '切换目录',
  'transcript.workspaceBoundLabel': '当前目录：{name}',
  'transcript.workspaceSandboxLabel': '当前使用默认会话目录',
  'transcript.starter.summarize.title': '梳理工作区',
  'transcript.starter.summarize.desc': '扫描目录结构，总结关键文件与后续事项',
  'transcript.starter.summarize.prompt': '请先浏览当前工作区的文件结构，总结核心内容，并指出需要注意的问题或下一步建议。',
  'transcript.starter.review.title': '代码与文档审查',
  'transcript.starter.review.desc': '检查潜在风险、边界情况并提出修改建议',
  'transcript.starter.review.prompt': '请审查当前工作区中的代码或文档，指出潜在风险与可优化之处，在修改前先给出具体方案。',
  'transcript.starter.doc.title': '整理交接清单',
  'transcript.starter.doc.desc': '提炼关键结论与待办，生成清晰交接文档',
  'transcript.starter.doc.prompt': '请阅读工作区中的相关材料，整理一份结构清晰、包含核心结论与行动项的交接说明。',
  'transcript.you': '你',
  'transcript.assistant': 'Nimi Harness',
  'transcript.thinking': '思考过程',
  'transcript.thinkingStream': '正在思考…',
  'transcript.thinkingRedacted': '已启用推理',
  'transcript.stepsCount': '{count} 项步骤',
  'transcript.copiedFromHome': '从 Nimi Home 导入',
  'transcript.continuedInHarness': '在 Nimi Harness 继续',
  'transcript.jumpLatest': '回到底部',
  'transcript.openingSession': '正在打开会话…',
  'transcript.openFile': '打开',
  'transcript.inspectFile': '检查',
  'transcript.viewOutput': '输出结果',
  'transcript.viewValidation': '查看参数校验反馈',
  'transcript.interruptedHint': '再次允许前请先检查工作区状态。',
  'transcript.feedbackLabel': '审阅反馈',
  'transcript.toolStatus.running': '执行中',
  'transcript.toolStatus.waiting': '待审批',
  'transcript.toolStatus.done': '已完成',
  'transcript.toolStatus.error': '失败',
  'transcript.toolStatus.changesRequested': '已退回修改',
  'transcript.toolStatus.declined': '已拒绝',
  'transcript.toolStatus.readonlyBlocked': '只读已拦截',
  'transcript.toolStatus.expired': '审批超时',
  'transcript.toolFailure.invalid-arguments': '参数无效',
  'transcript.toolFailure.blocked': '已拦截',
  'transcript.toolFailure.interrupted': '结果未确认',
  'transcript.toolFailure.other': '执行失败',

  // Decisions / Approval
  'decision.badge': '需要审批',
  'decision.writeTitle': '写入文件',
  'decision.editTitle': '编辑文件',
  'decision.shellTitle': '运行终端命令',
  'decision.webFetchTitle': '抓取网页内容',
  'decision.webFetchLocalTitle': '访问本机地址 (Localhost)',
  'decision.webFetchLocalRedirectTitle': '允许重定向至本机地址',
  'decision.webFetchPrivateTitle': '访问私网地址 (Private LAN)',
  'decision.webFetchPrivateRedirectTitle': '允许重定向至私网地址',
  'decision.loopbackBadge': '本机',
  'decision.privateLanBadge': '私网',
  'decision.redirectBadge': '重定向',
  'decision.webFetchLocalWarning': '本机网络访问提示：该请求将访问本机回环服务。授权仅对当前精确目标生效一次，目标变更或重定向会再次确认。',
  'decision.webFetchLocalRedirectWarning': '重定向至本机提示：远端响应将请求重定向至本机回环服务。授权仅对当前精确目标生效一次。',
  'decision.webFetchPrivateWarning': '私网访问提示：该请求将访问局域网/私有网络地址。授权仅对当前精确目标生效一次，目标变更或重定向会再次确认。',
  'decision.webFetchPrivateRedirectWarning': '重定向至私网提示：响应将请求重定向至局域网/私有网络地址。授权仅对当前精确目标生效一次。',
  'decision.transcribeTitle': '转写音频文件',
  'decision.shareTitle': '分享结果文件',
  'decision.integrationTitle': '调用 Nimi 集成',
  'decision.genericTitle': '允许执行 {name}？',
  'decision.writeWarning': '此路径的现有内容将被覆盖。',
  'decision.emptyFile': '写入空文件。',
  'decision.replacements': '{count} 处替换',
  'decision.allowOnce': '仅允许一次',
  'decision.allowSession': '本会话均允许',
  'decision.requestChanges': '提出修改意见',
  'decision.decline': '拒绝',
  'decision.feedbackPrompt': '希望助手如何修改？',
  'decision.feedbackPlaceholder': '说明你需要调整的内容…',
  'decision.sendFeedback': '拒绝并发送反馈',
  'decision.cancel': '取消',
  'decision.fullArgs': '完整参数',
  'decision.readBadge': '读取',
  'decision.writeBadge': '写入',
  'decision.controlPlaneWarning': '控制面文件保护：修改构建/脚本/Git 配置需要显式审批（可选择本会话均允许）。',
  'decision.freeShellWarning': '安全提示：获批命令在当前操作系统用户权限下运行（继承开发工具链环境并启用凭据黑名单与 .env 凭据输出脱敏），且仅支持单次授权。',
  'decision.recentAiEditedLabel': '本会话近期由 AI 改动的文件：',

  // Model & Reasoning & Conflict
  'model.choose': '选择模型',
  'model.configuration': '模型配置',
  'model.searchPlaceholder': '搜索模型、连接器或配置…',
  'model.filter.all': '全部',
  'model.filter.cloud': '云端',
  'model.filter.local': '本机',
  'model.filter.saved': '已保存',
  'model.group.saved': '已保存配置',
  'model.group.local': '本机模型 (Local)',
  'model.group.cloud': '云端 · {name}',
  'model.badge.local': '本机',
  'model.badge.cloud': '云端',
  'model.badge.notSet': '未配置',
  'model.localUnconfigured': '在 Nimi Home 中配置本机模型',
  'model.emptySearch': '没有匹配的模型。',
  'model.loadingRoutes': '正在加载云端与本机模型…',
  'model.reasoning': '推理强度',
  'model.reasoning.default': '默认',
  'model.reasoning.off': '关闭',
  'model.reasoning.model-default': '开启',
  'model.reasoning.minimal': '极低',
  'model.reasoning.low': '低',
  'model.reasoning.medium': '中',
  'model.reasoning.high': '高',
  'model.reasoning.xhigh': '极高',
  'model.reasoning.maximum': '最高',
  'model.conflictTitle': '模型配置已变更',
  'model.invalidPartnerConfig': '请在 Nimi Home 中检查伙伴的文本模型配置，然后重新发送任务。',
  'model.conflictMessage': '该会话在 Nimi Home 中的模型配置已更新。一键采用新配置即可保留全部历史继续对话。',
  'model.adoptUpdated': '采用更新后的模型',
  'model.missingMessage': '请选择可用的文本模型以继续此会话。',
  'model.openSettings': '模型与权限设置',
  'model.stopBeforeSwitch': '请先停止当前任务再切换模型。',
  'partner.missingTitle': '尚未配置可用伙伴',
  'partner.missingMessage': '发送任务前，请先在 Nimi Home 中添加或授权一位本地伙伴。',
  'partner.manageInHome': '在 Home 管理伙伴',
  'partner.noneReady': '未配置伙伴',

  // Composer & Status
  'composer.placeholder': '输入任务、描述需求，或直接拖入文件…',
  'composer.placeholderQueue': '添加排队追问…',
  'composer.hint': 'Enter 发送 · Shift+Enter 换行 · 拖入文件可附加到工作区',
  'composer.attach': '附加文件',
  'composer.send': '发送',
  'composer.queue': '加入队列',
  'composer.importing': '正在复制文件到工作区…',
  'composer.editLast': '编辑上一条消息',
  'composer.working': '处理中…',
  'composer.waitingDecision': '等待你的审批',
  'composer.pausedClosed': '上次关闭后已暂停',
  'composer.stopped': '任务已停止。你可以检查文件或发送新请求。',
  'composer.resume': '继续执行',
  'composer.stop': '停止',
  'composer.queuedCount': '{count} 条排队追问',
  'composer.removeQueued': '移除',
  'composer.queuedRunningHint': '停止当前任务也会撤回排队中的追问。',
  'composer.queuedIdleHint': '排队追问将随下次输入一并发送。',
  'composer.attachedFiles': '已附加文件',

  // Inspector Drawer
  'inspector.region': '工作区面板',
  'inspector.tabsLabel': '面板标签',
  'inspector.files': '文件',
  'inspector.session': '会话与预设',
  'inspector.integrations': '集成',
  'inspector.refresh': '刷新',
  'inspector.close': '收起面板',
  'inspector.backFolder': '返回上级目录',
  'inspector.emptyFolder': '此目录为空。',
  'inspector.moreFiles': '加载更多文件',
  'inspector.attachDraft': '附加到草稿',
  'inspector.attachedDraft': '已附加',
  'inspector.retryAttach': '重试附加',
  'inspector.fitImage': '适应窗口',
  'inspector.actualSize': '原始尺寸',
  'inspector.showInFolder': '在文件夹中显示',
  'inspector.imageError': '无法预览此图片，请在文件夹中打开查看。',
  'inspector.binaryHint': '请在文件夹中打开查看此文件。',
  'inspector.pageOf': '第 {page} / {pages} 页',
  'inspector.first': '首页',
  'inspector.prev': '上一页',
  'inspector.next': '下一页',
  'inspector.last': '末页',

  // Session & Presets tab
  'settings.usageTitle': '上下文与 Token 用量',
  'settings.usageStats': '输入 {input} · 输出 {output}',
  'settings.usageWindow': '{used} / {total} tokens',
  'settings.usageNone': '本会话尚无 Token 用量记录。',
  'settings.instructionsTitle': '会话指令',
  'settings.instructionsPlaceholder': '设定本会话的协作偏好（如代码规范、输出约束）…',
  'settings.instructionsHint': '作用于后续回复；清空即可恢复默认指令。',
  'settings.instructionsRunning': '请等当前任务结束或停止后再编辑指令。',
  'settings.saveInstructions': '保存指令',
  'settings.saved': '已保存',
  'settings.presetsTitle': '常用指令预设',
  'settings.presetsEmpty': '暂无预设，可将当前指令保存为预设以便复用。',
  'settings.presetNamePlaceholder': '预设名称（如：代码审查）',
  'settings.saveAsPreset': '存为预设',
  'settings.applyPreset': '应用',
  'settings.deletePreset': '删除',
  'settings.presetDeleted': '已删除预设“{name}”',
  'settings.undo': '撤销',
  'settings.allowlistTitle': '本会话已放行工具',
  'settings.allowlistHint': '仅在当前会话内存中有效，关闭后自动清空。',

  // Integrations tab
  'integrations.title': '已授权的 Home 集成',
  'integrations.subtitle': '在 Nimi Home 中授权给 Nimi Harness 使用的外部工具。',
  'integrations.manageInHome': '在 Nimi Home 中管理',
  'integrations.empty': '尚未向 Nimi Harness 授权外部集成。',
  'integrations.emptyHint': '在 Nimi Home 中授权读取或写入集成后，助手即可在审批下调用外部服务。',
  'integrations.online': '可用',
  'integrations.offline': '离线',

  // Remote Companion UI
  'remote.title': 'Nimi Harness 远程伴侣',
  'remote.webDescription': '在浏览器中继续电脑端会话、审批工具操作并查看工作区文件。',
  'remote.sessions': 'PC 会话',
  'remote.refresh': '刷新',
  'remote.newSession': '新建 PC 会话',
  'remote.noProviders': '未发现已在线的 PC Harness。请在电脑上打开 Nimi Harness 并在 Nimi Home 中授权此设备。',
  'remote.chooseProvider': 'PC 主机',
  'remote.noListPerm': '请在电脑的 Nimi Home 中授予此设备读取会话列表的权限。',
  'remote.noSessions': '该电脑上还没有会话。',
  'remote.loadMore': '加载更多',
  'remote.selectSession': '选择一个 PC 会话以查看聊天记录、审批工具调用或浏览工作区文件。',
  'remote.tabsLabel': '会话视图',
  'remote.tabChat': '对话',
  'remote.tabFiles': '文件',
  'remote.backSessions': '会话列表',
  'remote.loadOlder': '加载更早消息',
  'remote.emptyChat': '该会话暂无消息。在下方发送任务即可在电脑上执行。',
  'remote.sendPlaceholder': '向 PC 会话发送任务…',
  'remote.attachFile': '上传附件',
  'remote.uploading': '正在上传 {name}…',
  'remote.send': '发送',
  'remote.stop': '停止',
  'remote.retrySend': '重试发送',
  'remote.dismissNotice': '知道了',
  'remote.sendUnknownOutcome': '发送过程中连接断开，电脑端可能已收到此消息。重新连接后请先核对对话记录，再决定是否重新发送。',
  'remote.decisionUnknownOutcome': '提交审批时连接断开，重新连接后请重新核对审批状态。',
  'remote.stage.idle': '就绪',
  'remote.stage.queued': '已排队',
  'remote.stage.placed': '已接收',
  'remote.stage.generating': '生成中…',
  'remote.stage.waiting': '等待审批',
  'remote.stage.tools': '执行工具',
  'remote.stage.done': '已完成',
  'remote.stage.unanswered': '未产生回复',
  'remote.connectingProgress': '正在连接 PC 进度…',
  'remote.disconnectedProgress': '正在重新连接电脑…',
  'remote.reconnect': '重新连接',
  'remote.openOnPcDecision': '该工具参数过大无法远程预览，请在电脑端打开 Nimi Harness 审批。',
  'remote.checkDecision': '检查待审批项',
  'remote.allowOnPc': '允许一次',
  'remote.filesEmpty': '此目录为空。',
  'remote.download': '预览 / 下载',
  'remote.downloading': '下载中…',
  'remote.saveFile': '保存 {name}',
  'remote.downloadById': '按分享文件 ID 下载',
  'remote.fileIdPlaceholder': '粘贴分享的文件 UUID…',
  'remote.truncatedPreview': '仅显示前 64 KiB，保存文件可查看完整内容。',
  'remote.truncatedStream': '仅显示最新 8,192 字符，完整回复请在电脑端查看。',
};

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, zh };

function readStoredLocale(): Locale | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return stored === 'en' || stored === 'zh' ? stored : null;
  } catch {
    return null;
  }
}

function readNavigatorLanguage(): string | null {
  return typeof navigator !== 'undefined' && typeof navigator.language === 'string'
    ? navigator.language
    : null;
}

export function detectInitialLocale(): Locale {
  return resolveNimiStartupLocale({
    supportedLocales: SUPPORTED_LOCALES,
    storedLocale: readStoredLocale(),
    navigatorLanguage: readNavigatorLanguage(),
    fallback: 'en',
  });
}

export function applyStartupHostLocaleOnce(options: {
  hostLocaleSource?: NimiHostLocaleSource | null;
  isStale: () => boolean;
  applyLocale: (locale: Locale) => void;
}): Promise<Locale | null> {
  if (options.isStale() || readStoredLocale() !== null) {
    return Promise.resolve(null);
  }
  const source = options.hostLocaleSource === undefined
    ? DEFAULT_HOST_LOCALE_SOURCE
    : options.hostLocaleSource;
  return readNimiHostLocale(source)
    .then((hostLocale) => {
      if (options.isStale() || readStoredLocale() !== null) {
        return null;
      }
      const resolved = resolveNimiStartupLocale({
        supportedLocales: SUPPORTED_LOCALES,
        storedLocale: null,
        hostLocale,
        navigatorLanguage: readNavigatorLanguage(),
        fallback: 'en',
      });
      options.applyLocale(resolved);
      return resolved;
    })
    .catch(() => null);
}

export function localizeDefaultSessionTitle(
  title: string,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  if (title === 'First session') return t('sidebar.firstSession');
  if (title === 'New session') return t('sidebar.newSession');
  return title;
}

export function translate(locale: Locale, key: TranslationKey, vars?: Record<string, string | number>): string {
  let text = dictionaries[locale][key] ?? en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

type I18nContextValue = {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  hostLocaleSource,
}: {
  children: ReactNode;
  hostLocaleSource?: NimiHostLocaleSource | null;
}) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);
  const manualOverrideRef = useRef(false);

  const setLocale = useCallback((next: Locale) => {
    manualOverrideRef.current = true;
    setLocaleState(next);
    try { window.localStorage.setItem(LOCALE_STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'en' ? 'zh' : 'en');
  }, [locale, setLocale]);

  useEffect(() => {
    let cancelled = false;
    void applyStartupHostLocaleOnce({
      hostLocaleSource,
      isStale: () => cancelled || manualOverrideRef.current,
      applyLocale: (resolved) => {
        setLocaleState((current) => (current === resolved ? current : resolved));
      },
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    }
  }, [locale]);

  const t = useCallback((key: TranslationKey, vars?: Record<string, string | number>) => {
    return translate(locale, key, vars);
  }, [locale]);

  const value = useMemo(() => ({ locale, setLocale, toggleLocale, t }), [locale, setLocale, toggleLocale, t]);
  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (!value) {
    return {
      locale: 'en',
      setLocale: () => {},
      toggleLocale: () => {},
      t: (key, vars) => translate('en', key, vars),
    };
  }
  return value;
}
