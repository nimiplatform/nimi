import type { DefaultTheme } from 'vitepress'

const buildJourneySidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Start',
    items: [
      { text: 'Choose a starting point', link: '/start/' },
      { text: 'Develop with AI', link: '/start/develop-with-ai' },
      { text: 'Set up your environment', link: '/start/install' },
      { text: 'Get a first reply', link: '/start/create-an-app' },
      { text: 'Build a notes app', link: '/start/hello-nimi-notes' },
      { text: 'Troubleshooting', link: '/start/troubleshooting' },
    ],
  },
  {
    text: 'Build Apps',
    items: [
      { text: 'Connect an existing app', link: '/build/' },
      { text: 'App Shell & Nimi Center', link: '/build/app-shell' },
      { text: 'Storage & Access', link: '/build/storage-and-access' },
      { text: 'Connect a Web App', link: '/start/connect-web-app' },
      { text: 'Connect an Android App', link: '/start/connect-android-app' },
      { text: 'Kit UI (Optional)', link: '/build/kit-ui' },
      { text: 'Reference Apps', link: '/build/reference-apps' },
    ],
  },
  {
    text: 'Ship',
    items: [
      { text: 'Publishing Overview', link: '/ship/' },
      { text: 'Desktop (.nimiapp)', link: '/ship/desktop' },
      { text: 'Hosted Web & Mobile', link: '/ship/web-and-mobile' },
    ],
  },
]

const capabilitiesSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'TypeScript SDK',
    items: [
      { text: 'SDK Overview', link: '/sdk/' },
      { text: 'First AI Call', link: '/sdk/first-ai-call' },
      { text: 'Tools & Structured Output', link: '/sdk/tools-and-structured' },
      { text: 'Vercel AI Adapter', link: '/sdk/adapters' },
      { text: 'Let users choose models', link: '/sdk/ai-config-surface' },
      { text: 'Runtime Client', link: '/sdk/runtime-client' },
      { text: 'Realm & World Client', link: '/sdk/realm-world-client' },
      { text: 'Transport, Types & Errors', link: '/sdk/transport-and-error' },
    ],
  },
  {
    text: 'Runtime, Cognition & Integrations',
    items: [
      { text: 'Runtime Overview', link: '/runtime/' },
      { text: 'CLI & Config', link: '/runtime/cli-and-config' },
      { text: 'Local Models & Loadouts', link: '/runtime/local-models' },
      { text: 'Connectors & Providers', link: '/runtime/connectors-and-providers' },
      { text: 'Streaming & Async Jobs', link: '/runtime/streaming' },
      { text: 'Multimodal Media', link: '/runtime/multimodal' },
      { text: 'Voice Asset Lifecycle', link: '/runtime/voice-asset-lifecycle' },
      { text: 'AI Risk Control', link: '/runtime/ai-risk-control' },
      { text: 'Account & Session Auth', link: '/runtime/account-and-session' },
      { text: 'LocalAgents & Memory', link: '/runtime/agents-and-memory' },
      { text: 'Integrations & Activity', link: '/runtime/integrations' },
      { text: 'Local Audit & Usage', link: '/runtime/audit-local' },
    ],
  },
]

const referenceSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Developer Reference',
    items: [
      { text: 'Reference Hub', link: '/reference/' },
      { text: 'App Manifest (v2)', link: '/reference/manifest' },
      { text: 'nimi-app CLI & Vite Plugin', link: '/reference/cli' },
      { text: 'AI capabilities', link: '/reference/capabilities' },
      { text: 'App Access Scopes', link: '/reference/app-access' },
      { text: 'Error Ownership & Codes', link: '/reference/error-ownership' },
      { text: 'States and transitions', link: '/reference/state-machines' },
      { text: 'Glossary', link: '/reference/glossary' },
      { text: 'AI Agent Bootstrap', link: '/agent' },
    ],
  },
  {
    text: 'Contributors & Lab',
    items: [
      { text: 'Nimi Coding Overview', link: '/nimicoding/' },
      { text: 'Nimi Coding CLI Reference', link: '/nimicoding/cli-reference' },
      { text: 'Use Nimi Lab', link: '/start/use-nimi-lab' },
    ],
  },
]

const architectureSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Platform Architecture',
    items: [
      { text: 'Platform Overview', link: '/platform/' },
      { text: 'Philosophy of Nimi', link: '/philosophy' },
      { text: 'Protocol & Remote Topology', link: '/platform/protocol' },
      { text: 'Characters & LocalAgents', link: '/platform/agents' },
      { text: 'Realm & Worlds', link: '/platform/worlds-and-realm' },
    ],
  },
]

const homeSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Nimi Home',
    items: [
      { text: 'Get started with Home', link: '/desktop/' },
      { text: 'Conversations, Voice & Handoff', link: '/desktop/conversations' },
      { text: 'Models, Loadouts & Connectors', link: '/desktop/local-ai' },
    ],
  },
  {
    text: 'Desktop display apps',
    items: [
      { text: 'Display a partner', link: '/avatar/' },
      { text: 'Live2D Integration', link: '/avatar/live2d-integration' },
      { text: 'VRM and VRMA works', link: '/avatar/vrm-motion-authoring' },
    ],
  },
]

export const sidebarEn: DefaultTheme.Sidebar = {
  '/start/use-nimi-lab': referenceSidebar,
  '/start/': buildJourneySidebar,
  '/build/': buildJourneySidebar,
  '/ship/': buildJourneySidebar,
  '/sdk/': capabilitiesSidebar,
  '/runtime/': capabilitiesSidebar,
  '/reference/': referenceSidebar,
  '/nimicoding/': referenceSidebar,
  '/platform/': architectureSidebar,
  '/philosophy': architectureSidebar,
  '/desktop/': homeSidebar,
  '/avatar/': homeSidebar,
}
