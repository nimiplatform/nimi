import { createCoreHeroDemo } from './core-hero-demo.js';
import { createPreviewTranslate } from '../i18n/preview-messages.js';
import { createRemainingAppPreviewContent } from './landing-content.remaining-apps.js';
import { appPreviewMessagesZh } from './app-preview-messages.zh.js';
import type { LandingContent } from './landing-content.js';
import { createZhiyuPreviewContent } from './landing-content.zhiyu.js';
import { createUtopiaPreviewContent } from './landing-content.utopia.js';
import { createShijingPreviewContent } from './landing-content.shijing.js';
import { createParentosPreviewContent } from './landing-content.parentos.js';
import { createStorybookPreviewContent } from './landing-content.storybook.js';
import { createOddBureauPreviewContent } from './landing-content.odd-bureau.js';
import { createJevSearchPreviewContent, createJevUltrafastPreviewContent, createMoneyPrinterPreviewContent, createOpenwhisprPreviewContent, createVideoLingoPreviewContent, createVoiceStudioPreviewContent } from './landing-content.third-party.js';

const t = createPreviewTranslate(appPreviewMessagesZh);
const coreDemoZh = createCoreHeroDemo('zh');

export const landingContentZh: LandingContent = {
  skipToContent: '跳转到主要内容',
  nav: {
    apps: '应用',
    worlds: '角色与世界',
    riskControl: '安全边界',
    create: '生态应用',
    developers: '开发者',
    docs: '文档',
    discord: 'Discord',
    menu: '页面导航',
    openMenu: '打开导航菜单',
    closeMenu: '关闭导航菜单',
  },
  hero: {
    slogan: '让 AI 真正属于你',
    sloganAccent: '真正属于你',
    subSlogan: "本地优先，模型由你自由选择。\n跨越不同应用与沉浸世界，构建你的个人 AI。",
    subSloganNote: "在已授权的应用间，与同一位 LocalAgent 接续对话。",
    downloadCta: "下载公开 Beta",
    downloadNote: "Apple Silicon Mac 与 Windows x86_64 公开 Beta。使用 Nimi 需要账号。",
    docsCta: '查看文档',
    demo: {
      ...coreDemoZh,
      appPreview: {
        locale: 'zh',
        messages: appPreviewMessagesZh,
        remainingApps: createRemainingAppPreviewContent(t),
        zhiyu: createZhiyuPreviewContent(t, 'zh'),
        utopia: createUtopiaPreviewContent('zh'),
        shijing: createShijingPreviewContent(t),
        parentos: createParentosPreviewContent(t),
        storybook: createStorybookPreviewContent(t),
        oddBureau: createOddBureauPreviewContent(t),
        jevSearch: createJevSearchPreviewContent(t),
        jevUltrafast: createJevUltrafastPreviewContent(t),
        moneyPrinter: createMoneyPrinterPreviewContent(t),
        openwhispr: createOpenwhisprPreviewContent(t),
        videoLingo: createVideoLingoPreviewContent(t),
        voiceStudio: createVoiceStudioPreviewContent(t),
      },
    },
  },
  apps: {
    title: "AI 不该只是一个单调的对话框。",
    subtitle: "在 Nimi，AI 化身为趁手、专注且保护隐私的本地应用。",
  },
  worlds: {
    title: '探索不同世界，\n遇见你的 AI 伙伴。',
    intro: '从 Home 的「探索」浏览世界与角色，把喜欢的角色添加为本地伙伴（Local Agent）。先看看不同的选择，再走进其中一个世界。',
    stops: [
      ['从「探索」看见更多世界', '历史长卷、市井日常、奇幻异域与未来远方，各有不同的生活与故事。可以浏览世界、切换分类，也可以搜索感兴趣的设定。'],
      ['不同世界，不同的伙伴', '每位角色都有自己的来处、性格与经历。士人、匠人、陶偶或异星居民，都可以成为与你交流的本地伙伴。'],
      ['选一个世界，走进去', '接下来以瓷炭院为例：人类与陶偶同住一座老院。先看看世界设定，再认识生活在这里的角色。'],
      ['从世界里的角色，到你的伙伴', '在角色资料中，可以将喜欢的角色添加为本地伙伴（Local Agent）。这份演示已添加禾罐，点「查看伙伴」就能找到它。'],
      ['在「我的伙伴」里找到它', '成为本地伙伴后，可以从这里再次找到它、查看资料并开始聊天。其他世界的角色也可以加入你的伙伴列表。'],
      ['从一句话开始深入了解', '禾罐的初遇对话已准备好。问问它为什么要等一道斜阳才肯落笔；后面还会在织羽里接着聊。'],
    ],
    cta: '了解角色与世界',
  },
  capabilities: {
    title: '本机还是云端，\n由你来选。',
    intro: '看一眼这台示例电脑已经准备好的能力，再看看云端的选择。',
    stops: [
      ['看看本机能做什么', '这里列出已准备好的文字、图像和语音能力。未设置的能力仍需要准备模型。'],
      ['找到写作使用的模型', '模型文件准备好后，文字可以在本机处理。可用模型取决于设备，登录与下载仍需联网。'],
      ['添加自己的云服务', '点这里可以搜索服务商、选择连接方式。已有连接也可以再添加一个，试试为工作和个人用途分别命名。'],
      ['为应用选择模型', '在连接的模型目录里选「配置到应用」，挑选使用方后再确认保存。云端请求会发给所选服务商，按服务商规则计费。'],
    ],
    costNote: 'Nimi 本身免费且开源。云端服务按对应服务商的规则计费，第三方 App 是否收费由发布者决定。',
    detailsLabel: '模型与费用',
    cta: '查看模型与运行条件',
  },
  riskControl: {
    title: '让 AI 发挥能力，\n让访问有边界。',
    intro: '应用能通过 Nimi 访问什么，可以在 Home 中查看。模型服务密钥由本机托管；文本生成中的输入、输出和工具参数，还会经过内容检查。',
    topicsLabel: '了解 Nimi 的安全边界',
    topics: ['应用访问有范围', '调用能力，不交出密钥', '命中规则，阻断处理'],
    previewLabel: '内容检查 · 开发预览',
    checkpoints: '检查范围：模型输入 · 生成中的输出 · 完整工具参数',
    stops: [
      ['先看清应用能访问什么', '在 Nimi Access 查看应用声明的访问范围。实际调用还受当前会话与对应服务规则约束。'],
      ['调用能力，不交出密钥', '这条云服务连接可供已配置的应用使用。经 Nimi 调用模型时，服务凭据由本机 Runtime 托管，不交给应用。'],
      ['试一次内容拦截', '发送下方带遮盖标记的示例，查看拦截结果，再自行编辑草稿。本机和云端文本生成共用这些内容规则。'],
    ],
    draft: '帮我看看，为什么这次连接没有成功？',
    marker: '［示例私钥 · 已遮盖］',
    notice: '模拟拦截：这次输入包含示例私钥，未提交给模型。草稿已保留，请编辑后再决定是否发送。',
    sampleNote: '交互示例：模拟拦截与编辑流程，不检测真实凭据。',
    editLabel: '编辑草稿',
    removeLabel: '移除示例私钥',
    editingNote: '草稿保持原样。请自行修改，或移除示例私钥后再发送。',
    submittedNote: '示例消息已提交。本页未调用模型，也不代表通过真实内容检查。',
    detailsLabel: '安全机制与检查边界',
    note: '内容检查为开发预览，当前源码构建可用；发布包支持情况见发布说明。',
    scope: '应用的 Nimi 访问范围由声明与当前受保护会话决定，可在 Home 中查看。模型服务凭据由本机 Runtime 托管。文本生成中的输入、输出与完整工具参数共用本机检查；工具执行和业务授权由应用负责。',
    limit: '内容检查目前识别特定完整 PEM 私钥和 GitHub classic PAT 格式，不是全面防泄漏或提示注入检测。已显示的文字无法撤回；图片、音视频和任意编码内容不在检查范围。命中后需由用户明确编辑，原始记录不会自动改写。',
    cta: '了解内容检查范围',
  },
  create: {
    title: '不同的应用，\n共同的 AI 基础。',
    intro: '从家庭记录、视频字幕到图表创作，不同应用围绕各自的任务设计，通过 Nimi 调用 AI。选一个看看，同一套基础能力如何进入不同工作流。',
    choices: ['家庭记录 · ParentOS', '视频字幕 · VideoLingo', '图表创作 · Draw.io'],
    stops: [
      ['AI 进入家庭记录', 'ParentOS 使用文字生成与语音转写，帮助整理成长观察。应用负责家庭场景，Nimi 提供 AI 能力。'],
      ['AI 进入视频工作流', 'VideoLingo 将语音转写与文字生成用于字幕制作和翻译。同样的 Nimi 能力，服务于不同的任务与界面。'],
      ['AI 进入图表创作', 'Draw.io 将文字生成用于图表创作。开发者可以围绕自己的工作流构建应用，使用 Nimi 提供的本地或云端 AI 能力。'],
    ],
    cta: '探索生态应用',
  },
  continuity: {
    title: '同一位 AI 伙伴，\n穿梭于不同应用。',
    intro: '支持 Local Agent 的应用，可以围绕同一位伙伴延续性格、记忆与可用对话上下文。试着在织羽留句话，再切到 Home，看看伙伴如何接着聊。',
    choices: ['织羽 · 对话', '织羽 · 伙伴记忆', 'Home · 同一伙伴', '再回织羽'],
    stops: [
      ['现在就在织羽里', '这是织羽应用的界面，当前伙伴是来自瓷炭院的禾罐。它保留同一份角色设定；你可以先留句话，再切换应用。'],
      ['记忆属于伙伴', '伙伴中心展示同一位 Local Agent 的长期记忆。这里有一条明确标注的演示记忆，可查看或修正；它不会因为切换应用而另起一份。'],
      ['换个界面，上下文仍在', '现在回到 Home 的伙伴聊天。刚才在织羽发送的消息仍在这段对话中；可以再补充一句。'],
      ['再回织羽，继续这段对话', '切回的是织羽应用，同一位伙伴、同一段对话。刚才在 Home 发出的消息也会出现在这里。'],
    ],
    note: '跨应用访问取决于声明与当前会话。长期记忆需开启，本页使用预置演示记忆；各应用的业务数据不会自动互通。',
    detailsLabel: '记忆与云端数据',
    details: '每位伙伴的记忆分别保存在本机。开启长期记忆后，相关内容可供后续交流使用；云端推理可能将相关上下文发送给所选服务商。这里用 Home 和独立应用织羽的预览演示对话接续。实际使用时，需要选择支持伙伴对话的应用并授权。',
  },
  developers: {
    title: '让用户在 Home 里\n认识你的应用。',
    intro: '从本机调试到用户第一次打开应用，看看开发者和用户各自在哪里操作。',
    stops: [
      ['找到开发者模式', '这是本地开发的入口。准备好工程后，Desktop 可以启动应用，供你调试。打开这个开关不会授予应用权限。'],
      ['看看用户读到的介绍', '以 ParentOS 为例。Home 应用详情展示用途和第一步，你可以在自己的 NIMI_APP.md 里写给用户。'],
      ['查看应用的 Nimi Access', '用户在这里查看应用的访问权限。应用通过受保护的会话，用 Nimi SDK 请求获准的能力。'],
    ],
    cta: '打开创建应用指南', source: '查看源代码',
  },
  guide: {
    label: 'Home 导览', previous: '上一步', next: '下一步', pause: '暂停播放', play: '自动播放', replay: '重看',
    explore: '自由探索', exploring: '自由探索中', resume: '回到导览',
    openApp: '打开「{app}」', backHome: '返回 Home', resumeHint: '随时可以接着看「{step}」。',
    loading: '正在打开交互演示…', unavailable: 'Home 演示未能加载。', retry: '重新加载',
  },
  getStarted: {
    title: '开启专属于你的个人 AI 时代。',
    subtitle: "从公开 Beta 开始，挑选心仪的生态应用，或结识一位新的 AI 伙伴——从你想做的事开始。",
    primaryCta: "下载公开 Beta",
    availability: "公开 Beta 已支持 Apple Silicon Mac 与 Windows x86_64。使用 Nimi 需要 Nimi 账号，并在浏览器中完成登录。",
    secondaryCta: '探索全部应用',
  },
  footer: {
    line1: 'MAKE AI TRULY YOURS',
    line2: "发现各类应用，遇见 AI 角色，探索不同世界。",
    navLabel: '页面',
    appsLabel: '应用',
    worldsLabel: '角色与世界',
    createLabel: '生态应用',
    developersLabel: '开发者',
    docsLabel: '文档',
    githubLabel: 'GitHub',
    downloadLabel: '下载状态',
    codeSigningLabel: '代码签名政策',
    securityLabel: '安全报告',
    termsLabel: '服务条款',
    privacyLabel: '隐私政策',
  },
  localeToggleLabel: '语言',
  localeOptions: {
    en: 'English',
    zh: '中文',
    switchToEn: '切换语言为英文',
    switchToZh: '切换语言为中文',
  },
};
