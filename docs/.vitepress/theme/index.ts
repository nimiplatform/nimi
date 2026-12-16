import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import PromptBox from './PromptBox.vue'
import SdkSurfaces from './SdkSurfaces.vue'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('PromptBox', PromptBox)
    app.component('SdkSurfaces', SdkSurfaces)
  },
} satisfies Theme
