import type { DefaultTheme } from 'vitepress'

const buildJourneySidebar: DefaultTheme.SidebarItem[] = [
  {
    text: '开始',
    items: [
      { text: '选择运行方式', link: '/zh/start/' },
      { text: '用 AI 开发应用', link: '/zh/start/develop-with-ai' },
      { text: '准备开发环境', link: '/zh/start/install' },
      { text: '收到第一条回复', link: '/zh/start/create-an-app' },
      { text: '制作笔记摘要应用', link: '/zh/start/hello-nimi-notes' },
      { text: '故障排查', link: '/zh/start/troubleshooting' },
    ],
  },
  {
    text: '开发应用',
    items: [
      { text: '接入已有项目', link: '/zh/build/' },
      { text: 'App Shell 与 Nimi Center', link: '/zh/build/app-shell' },
      { text: '存储与访问控制', link: '/zh/build/storage-and-access' },
      { text: '接入 Web App', link: '/zh/start/connect-web-app' },
      { text: '接入 Android App', link: '/zh/start/connect-android-app' },
      { text: 'Kit UI（可选）', link: '/zh/build/kit-ui' },
      { text: '参考应用', link: '/zh/build/reference-apps' },
    ],
  },
  {
    text: '发布应用',
    items: [
      { text: '发布总览', link: '/zh/ship/' },
      { text: '桌面端（.nimiapp）', link: '/zh/ship/desktop' },
      { text: 'Hosted Web 与移动端', link: '/zh/ship/web-and-mobile' },
    ],
  },
]

const capabilitiesSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'TypeScript SDK',
    items: [
      { text: 'SDK 总览', link: '/zh/sdk/' },
      { text: '第一次 AI 调用', link: '/zh/sdk/first-ai-call' },
      { text: '工具与结构化输出', link: '/zh/sdk/tools-and-structured' },
      { text: 'Vercel AI 适配器', link: '/zh/sdk/adapters' },
      { text: '让用户选择模型', link: '/zh/sdk/ai-config-surface' },
      { text: 'Runtime 客户端', link: '/zh/sdk/runtime-client' },
      { text: 'Realm 与世界客户端', link: '/zh/sdk/realm-world-client' },
      { text: '传输、类型与错误', link: '/zh/sdk/transport-and-error' },
    ],
  },
  {
    text: 'Runtime、Cognition 与协作',
    items: [
      { text: 'Runtime 总览', link: '/zh/runtime/' },
      { text: 'CLI 与配置', link: '/zh/runtime/cli-and-config' },
      { text: '本地模型与 Loadout', link: '/zh/runtime/local-models' },
      { text: 'Connector 与服务商', link: '/zh/runtime/connectors-and-providers' },
      { text: '流式与异步任务', link: '/zh/runtime/streaming' },
      { text: '多模态媒体', link: '/zh/runtime/multimodal' },
      { text: '语音资产生命周期', link: '/zh/runtime/voice-asset-lifecycle' },
      { text: 'AI 风险控制', link: '/zh/runtime/ai-risk-control' },
      { text: '账号与会话认证', link: '/zh/runtime/account-and-session' },
      { text: 'LocalAgent 与记忆', link: '/zh/runtime/agents-and-memory' },
      { text: '应用协作与活动', link: '/zh/runtime/integrations' },
      { text: '本地审计与用量', link: '/zh/runtime/audit-local' },
    ],
  },
]

const referenceSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: '开发者参考',
    items: [
      { text: '参考中心', link: '/zh/reference/' },
      { text: 'App 清单（v2）', link: '/zh/reference/manifest' },
      { text: 'nimi-app CLI 与 Vite 插件', link: '/zh/reference/cli' },
      { text: 'AI 能力清单', link: '/zh/reference/capabilities' },
      { text: 'App 访问权限', link: '/zh/reference/app-access' },
      { text: '错误归属与错误码', link: '/zh/reference/error-ownership' },
      { text: '状态与转换', link: '/zh/reference/state-machines' },
      { text: '术语表', link: '/zh/reference/glossary' },
      { text: 'AI Agent 引导入口', link: '/zh/agent' },
    ],
  },
  {
    text: '贡献者与调试工具',
    items: [
      { text: 'Nimi Coding 总览', link: '/zh/nimicoding/' },
      { text: 'Nimi Coding CLI 参考', link: '/zh/nimicoding/cli-reference' },
      { text: '使用 Nimi Lab', link: '/zh/start/use-nimi-lab' },
    ],
  },
]

const architectureSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: '平台架构',
    items: [
      { text: '平台总览', link: '/zh/platform/' },
      { text: 'Nimi 的哲学', link: '/zh/philosophy' },
      { text: '协议与远程拓扑', link: '/zh/platform/protocol' },
      { text: '角色与 LocalAgent', link: '/zh/platform/agents' },
      { text: 'Realm 与世界', link: '/zh/platform/worlds-and-realm' },
    ],
  },
]

const homeSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Nimi Home',
    items: [
      { text: '首次使用 Nimi Home', link: '/zh/desktop/' },
      { text: '对话、语音与交接', link: '/zh/desktop/conversations' },
      { text: '模型、Loadout 与 Connector', link: '/zh/desktop/local-ai' },
    ],
  },
  {
    text: 'Avatar',
    items: [
      { text: '使用 Avatar', link: '/zh/avatar/' },
      { text: 'Live2D 适配与集成', link: '/zh/avatar/live2d-integration' },
      { text: 'VRM 能力与动作编写', link: '/zh/avatar/vrm-motion-authoring' },
    ],
  },
]

export const sidebarZh: DefaultTheme.Sidebar = {
  '/zh/start/use-nimi-lab': referenceSidebar,
  '/zh/start/': buildJourneySidebar,
  '/zh/build/': buildJourneySidebar,
  '/zh/ship/': buildJourneySidebar,
  '/zh/sdk/': capabilitiesSidebar,
  '/zh/runtime/': capabilitiesSidebar,
  '/zh/reference/': referenceSidebar,
  '/zh/nimicoding/': referenceSidebar,
  '/zh/platform/': architectureSidebar,
  '/zh/philosophy': architectureSidebar,
  '/zh/desktop/': homeSidebar,
  '/zh/avatar/': homeSidebar,
}
