import type { DefaultTheme } from 'vitepress'

export const navEn: DefaultTheme.NavItem[] = [
  {
    text: 'Start',
    link: '/start/',
    activeMatch: '^/start/(index\\.html|develop-with-ai|install|create-an-app|hello-nimi-notes|troubleshooting|$)',
  },
  {
    text: 'Build Apps',
    link: '/build/',
    activeMatch: '^(/build/|/start/(connect-web-app|connect-android-app))',
  },
  {
    text: 'AI & Integrations',
    link: '/sdk/',
    activeMatch: '^/(sdk|runtime)/',
  },
  {
    text: 'Ship',
    link: '/ship/',
    activeMatch: '^/ship/',
  },
  {
    text: 'Architecture',
    link: '/platform/',
    activeMatch: '^/(platform|philosophy)',
  },
  {
    text: 'Reference',
    link: '/reference/',
    activeMatch: '^/(reference|nimicoding|agent|start/use-nimi-lab)',
  },
  {
    text: 'Nimi Home',
    link: '/desktop/',
    activeMatch: '^/(desktop|avatar)/',
  },
]
