import type { DefaultTheme } from 'vitepress'

export const navEn: DefaultTheme.NavItem[] = [
  {
    text: 'Start',
    link: '/start/',
    activeMatch: '^/start/(index\\.html|install|create-an-app|hello-nimi-notes|troubleshooting|$)',
  },
  {
    text: 'Build Apps',
    link: '/build/',
    activeMatch: '^(/build/|/start/(connect-web-app|connect-android-app|use-nimi-lab))',
  },
  {
    text: 'Capabilities',
    link: '/sdk/',
    activeMatch: '^/(sdk|runtime)/',
  },
  {
    text: 'Ship',
    link: '/ship/',
    activeMatch: '^/ship/',
  },
  {
    text: 'Reference',
    link: '/reference/',
    activeMatch: '^/(reference|nimicoding)/',
  },
  {
    text: 'Nimi Home',
    link: '/desktop/',
    activeMatch: '^/(platform|desktop|avatar)/',
  },
]
