import type { DefaultTheme } from 'vitepress'

export const navZh: DefaultTheme.NavItem[] = [
  {
    text: '开始',
    link: '/zh/start/',
    activeMatch: '^/zh/start/(index\\.html|develop-with-ai|install|create-an-app|hello-nimi-notes|troubleshooting|$)',
  },
  {
    text: '开发应用',
    link: '/zh/build/',
    activeMatch: '^(/zh/build/|/zh/start/(connect-web-app|connect-android-app))',
  },
  {
    text: 'AI 与协作',
    link: '/zh/sdk/',
    activeMatch: '^/zh/(sdk|runtime)/',
  },
  {
    text: '发布应用',
    link: '/zh/ship/',
    activeMatch: '^/zh/ship/',
  },
  {
    text: '架构',
    link: '/zh/platform/',
    activeMatch: '^/zh/(platform|philosophy)',
  },
  {
    text: '参考',
    link: '/zh/reference/',
    activeMatch: '^/zh/(reference|nimicoding|agent|start/use-nimi-lab)',
  },
  {
    text: 'Nimi Home',
    link: '/zh/desktop/',
    activeMatch: '^/zh/(desktop|avatar)/',
  },
]
