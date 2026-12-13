import type { DefaultTheme } from 'vitepress'

export const navZh: DefaultTheme.NavItem[] = [
  {
    text: '开始',
    link: '/zh/start/',
    activeMatch: '^/zh/start/(index\\.html|install|create-an-app|hello-nimi-notes|troubleshooting|$)',
  },
  {
    text: '开发 App',
    link: '/zh/build/',
    activeMatch: '^(/zh/build/|/zh/start/(connect-web-app|connect-android-app|use-nimi-lab))',
  },
  {
    text: '接入能力',
    link: '/zh/sdk/',
    activeMatch: '^/zh/(sdk|runtime)/',
  },
  {
    text: '交付 App',
    link: '/zh/ship/',
    activeMatch: '^/zh/ship/',
  },
  {
    text: '参考',
    link: '/zh/reference/',
    activeMatch: '^/zh/(reference|nimicoding)/',
  },
  {
    text: 'Nimi Home',
    link: '/zh/desktop/',
    activeMatch: '^/zh/(platform|desktop|avatar)/',
  },
]
