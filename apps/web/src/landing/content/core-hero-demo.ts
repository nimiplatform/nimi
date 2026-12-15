import { localizedPreviewApps } from './preview-apps.js';
import { createHomeChatData } from './home-chat-content.js';
import { createHomeDemoContent } from './home-demo-content.js';
import { createPreviewTranslate } from '../i18n/preview-messages.js';
import { sharedMessagesZh } from './app-preview-copy/shared.zh.js';
import { sharedMessagesEn } from './app-preview-copy/shared.en.js';
import { zhiyuMessagesZh } from './app-preview-copy/zhiyu.zh.js';
import { zhiyuMessagesEn } from './app-preview-copy/zhiyu.en.js';
import { createZhiyuPreviewContent } from './landing-content.zhiyu.js';
import { createUtopiaPreviewContent } from './landing-content.utopia.js';
import type { HeroDemo, HeroDemoAppItem } from './landing-content.js';
import type { LandingLocale } from '../i18n/locale.js';

const coreMessagesZh = {
  ...sharedMessagesZh,
  ...zhiyuMessagesZh,
};

const coreMessagesEn = {
  ...sharedMessagesEn,
  ...zhiyuMessagesEn,
};

const translateZh = createPreviewTranslate(coreMessagesZh);
const translateEn = createPreviewTranslate(coreMessagesEn);

const APP_ITEMS_ZH = localizedPreviewApps('zh');
const APP_ITEMS_EN = localizedPreviewApps('en');

const CORE_DEMO_CACHE: Partial<Record<LandingLocale, HeroDemo>> = {};

export function getHeroDemoAppItems(locale: LandingLocale): ReadonlyArray<HeroDemoAppItem> {
  return locale === 'zh' ? APP_ITEMS_ZH : APP_ITEMS_EN;
}

// Home and the companion seed are synchronous. Larger replicas load on demand.
export function createCoreHeroDemo(locale: LandingLocale): HeroDemo {
  const cached = CORE_DEMO_CACHE[locale];
  if (cached) return cached;

  const created: HeroDemo = locale === 'zh'
    ? {
      windowTitle: 'Nimi Home',
      nav: { home: '首页', chat: '聊天', explore: '探索', apps: '应用', runtime: 'AI 能力', cloud: '云服务', integrations: '集成', downloads: '下载', messages: '消息中心', settings: '设置', diagnostics: '高级与诊断' },
      home: createHomeDemoContent('zh'),
      chat: {
        greeting: '你好，Halliday！想从哪里开始？',
        inputPlaceholder: '向 Nimi 提问…',
        inputNote: '当前为演示界面，实际对话在 Nimi 桌面端进行。',
        sendLabel: '发送',
        backLabel: '返回',
        userName: 'Halliday',
        defaultTargetId: 'ai:assistant',
        scriptedReply: '这是一条演示回复，用于展示对话样式；真实回答由 Nimi 桌面端生成。',
        dateLocale: 'zh-CN',
        dateLabels: { today: '今天', yesterday: '昨天' },
        copy: {
          bubbleUserLabel: '你',
          bubbleAssistantLabel: '智能体',
          markdownCopyLabel: '复制',
          markdownCopiedLabel: '已复制',
          typingAgentRoleLabel: '智能体',
          typingThinkingLabel: '正在思考',
          typingStopLabel: '停止',
        },
        ...createHomeChatData('zh'),
      },
      apps: {
        title: '应用',
        countSuffix: ' 个 App',
        searchPlaceholder: '搜索应用、用途或能力',
        backLabel: '返回探索应用',
        launchLabel: '打开预览',
        tabs: ['概览', 'Nimi Access', 'AI 模型'],
        aboutTitle: '关于',
        versionLabel: '示例版本',
        moreInfoLabel: '更多信息',
        previewBadge: '选择应用即可试玩 · 使用演示数据',
        previewUnavailableTitle: '暂未提供预览',
        previewUnavailableBody: '此 App 暂未提供交互预览，请从应用库选择其他 App。',
        closeLabel: '关闭',
        items: APP_ITEMS_ZH,
      },
      appPreview: {
        locale: 'zh',
        messages: coreMessagesZh,
        zhiyu: createZhiyuPreviewContent(translateZh, 'zh'),
        utopia: createUtopiaPreviewContent('zh'),
      },
    }
    : {
      windowTitle: 'Nimi Home',
      nav: { home: 'Home', chat: 'Chat', explore: 'Explore', apps: 'Apps', runtime: 'AI Capabilities', cloud: 'Cloud Services', integrations: 'Integrations', downloads: 'Downloads', messages: 'Message center', settings: 'Settings', diagnostics: 'Advanced & diagnostics' },
      home: createHomeDemoContent('en'),
      chat: {
        greeting: 'Hi, Halliday! Where shall we begin today?',
        inputPlaceholder: 'Ask your AI companion…',
        inputNote: 'Interactive preview; real conversations take place inside the Nimi desktop app.',
        sendLabel: 'Send',
        backLabel: 'Back',
        userName: 'Halliday',
        defaultTargetId: 'ai:assistant',
        scriptedReply: 'This is a sample reply demonstrating UI flow; real responses are generated live by the Nimi desktop app.',
        dateLocale: 'en-US',
        dateLabels: { today: 'Today', yesterday: 'Yesterday' },
        copy: {
          bubbleUserLabel: 'You',
          bubbleAssistantLabel: 'Agent',
          markdownCopyLabel: 'Copy',
          markdownCopiedLabel: 'Copied',
          typingAgentRoleLabel: 'Agent',
          typingThinkingLabel: 'Thinking',
          typingStopLabel: 'Stop',
        },
        ...createHomeChatData('en'),
      },
      apps: {
        title: 'Apps',
        countSuffix: ' Apps',
        searchPlaceholder: 'Search apps, tasks or capabilities',
        backLabel: 'Back to Explore apps',
        launchLabel: 'Open preview',
        tabs: ['Overview', 'Nimi Access', 'AI Models'],
        aboutTitle: 'About',
        versionLabel: 'Preview version',
        moreInfoLabel: 'More info',
        previewBadge: 'Choose an app to try it with sample data',
        previewUnavailableTitle: 'Preview not available',
        previewUnavailableBody: 'Interactive preview isn\'t available for this app yet. Choose another from the app library.',
        closeLabel: 'Close',
        items: APP_ITEMS_EN,
      },
      appPreview: {
        locale: 'en',
        messages: coreMessagesEn,
        zhiyu: createZhiyuPreviewContent(translateEn, 'en'),
        utopia: createUtopiaPreviewContent('en'),
      },
    };

  CORE_DEMO_CACHE[locale] = created;
  return created;
}

export const LOCALE_TOGGLE_OPTIONS: Record<LandingLocale, {
  en: string;
  zh: string;
  switchToEn: string;
  switchToZh: string;
}> = {
  zh: {
    en: 'English',
    zh: '中文',
    switchToEn: '切换语言为英文',
    switchToZh: '切换语言为中文',
  },
  en: {
    en: 'English',
    zh: '中文',
    switchToEn: 'Switch language to English',
    switchToZh: 'Switch language to Chinese',
  },
};
