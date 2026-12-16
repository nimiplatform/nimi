import type { LandingLocale } from '../landing/i18n/locale.js';

export type LaunchpadTab = 'audit' | 'adapt' | 'create' | 'code';
export type CodeFlavor = 'sdk' | 'vercel';
export type ScaleTier = 0 | 1 | 2 | 3;
export type OrbitStepIndex = 0 | 1 | 2 | 3;
export type MatrixMode = 'legacy' | 'coexist';
export type UserAModelMode = 'local' | 'cloud';
export type UserBAccessMode = 'guest' | 'connected';
export type ProofIconId = 'book' | 'languages' | 'terminal' | 'globe';
export type OrbitSatelliteId = 'model' | 'translator' | 'voice' | 'companion';
export type ToneId = 'jade' | 'slate' | 'amber' | 'sky' | 'violet';

export const DAILY_RUNS_PER_USER = 10 as const;

export const LAUNCHPAD_TAB_ORDER: readonly [LaunchpadTab, LaunchpadTab, LaunchpadTab, LaunchpadTab] = [
  'audit',
  'adapt',
  'create',
  'code',
];

export type ScaleLevel = {
  readonly id: ScaleTier;
  readonly users: number;
  readonly userCountLabel: string;
  readonly compactCount: string;
  readonly dailyRuns: number;
  readonly dailyRunsLabel: string;
  readonly visibleUserCount: 1 | 3;
  readonly hasOverflow: boolean;
  readonly label: Readonly<Record<LandingLocale, string>>;
};

export const SCALE_LEVELS: readonly [ScaleLevel, ScaleLevel, ScaleLevel, ScaleLevel] = [
  {
    id: 0,
    users: 1,
    userCountLabel: '1',
    compactCount: '1',
    dailyRuns: 10,
    dailyRunsLabel: '10',
    visibleUserCount: 1,
    hasOverflow: false,
    label: { zh: '1 位用户', en: '1 user' },
  },
  {
    id: 1,
    users: 100,
    userCountLabel: '100',
    compactCount: '100',
    dailyRuns: 1_000,
    dailyRunsLabel: '1,000',
    visibleUserCount: 3,
    hasOverflow: true,
    label: { zh: '100 位用户', en: '100 users' },
  },
  {
    id: 2,
    users: 10_000,
    userCountLabel: '10,000',
    compactCount: '10K',
    dailyRuns: 100_000,
    dailyRunsLabel: '100,000',
    visibleUserCount: 3,
    hasOverflow: true,
    label: { zh: '10,000 位用户', en: '10,000 users' },
  },
  {
    id: 3,
    users: 100_000,
    userCountLabel: '100,000',
    compactCount: '100K',
    dailyRuns: 1_000_000,
    dailyRunsLabel: '1,000,000',
    visibleUserCount: 3,
    hasOverflow: true,
    label: { zh: '100,000 位用户', en: '100,000 users' },
  },
];

export const DEVELOPERS_CODE_EXAMPLES = {
  glass: [
    "import { waitForNimiShell } from '@nimiplatform/app-shell';",
    "import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';",
    "import { textPart } from '@nimiplatform/sdk/contracts';",
    '',
    'export async function summarizeNotes(notes: string) {',
    '  const shell = await waitForNimiShell();',
    '  if (!shell.scope) {',
    "    shell.openCenter({ section: 'account' }); // Guest-safe when signed out",
    '    return null;',
    '  }',
    '',
    "  const model = createNimiLocalAppTextModel(shell.scope.client.ai, { slotId: 'main' });",
    '  const { text } = await model.generateText({',
    "    messages: [{ role: 'user', content: [textPart(`Summarize in 3 bullets:\\n${notes}`)] }],",
    '  });',
    '  return text;',
    '}',
  ].join('\n'),
  sdk: [
    "import { waitForNimiShell } from '@nimiplatform/app-shell';",
    "import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';",
    "import { textPart } from '@nimiplatform/sdk/contracts';",
    '',
    'export async function summarizeNotes(notes: string) {',
    '  const shell = await waitForNimiShell();',
    '  if (!shell.scope) {',
    "    shell.openCenter({ section: 'account' });",
    '    return { needsSignIn: true as const };',
    '  }',
    '',
    '  const model = createNimiLocalAppTextModel(shell.scope.client.ai, {',
    "    slotId: 'main',",
    '  });',
    '  const { text } = await model.generateText({',
    '    messages: [',
    '      {',
    "        role: 'user',",
    '        content: [textPart(`Summarize these reading notes in 3 bullet points:\\n\\n${notes}`)],',
    '      },',
    '    ],',
    '  });',
    '  return { needsSignIn: false as const, text };',
    '}',
    '',
    "const sampleNotes = 'Ch. 4: Raft separates leader election, log replication, and safety.';",
    'await summarizeNotes(sampleNotes);',
  ].join('\n'),
  vercel: [
    "import { isStepCount, streamText } from 'ai';",
    "import { waitForNimiShell } from '@nimiplatform/app-shell';",
    "import { createNimiLocalAppVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';",
    '',
    'export async function streamSummary(notes: string) {',
    '  const shell = await waitForNimiShell();',
    '  if (!shell.scope) {',
    "    shell.openCenter({ section: 'account' });",
    '    return { needsSignIn: true as const };',
    '  }',
    '',
    '  const model = createNimiLocalAppVercelLanguageModel({',
    '    ai: shell.scope.client.ai,',
    "    executionMode: 'stream',",
    "    slotId: 'main',",
    '  });',
    '  const result = streamText({',
    '    model,',
    '    prompt: `Summarize these reading notes in 3 bullet points:\\n\\n${notes}`,',
    '    stopWhen: isStepCount(5),',
    '  });',
    '  return { needsSignIn: false as const, result };',
    '}',
    '',
    "const sampleNotes = 'Ch. 4: Raft separates leader election, log replication, and safety.';",
    'await streamSummary(sampleNotes);',
  ].join('\n'),
} as const;

export type ToolchainItem = {
  readonly id: 'app-tools' | 'app-shell' | 'sdk' | 'vercel' | 'kit' | 'spec';
  readonly name: string;
  readonly license: string;
  readonly href: string;
};

export const TOOLCHAIN_INDEX: readonly ToolchainItem[] = [
  {
    id: 'app-tools',
    name: '@nimiplatform/app-tools',
    license: 'Apache-2.0',
    href: 'https://github.com/nimiplatform/nimi/tree/main/app-tools',
  },
  {
    id: 'app-shell',
    name: '@nimiplatform/app-shell',
    license: 'MIT',
    href: 'https://github.com/nimiplatform/nimi/tree/main/packages/app-shell',
  },
  {
    id: 'sdk',
    name: '@nimiplatform/sdk',
    license: 'Apache-2.0',
    href: 'https://github.com/nimiplatform/nimi/tree/main/sdks/typescript',
  },
  {
    id: 'vercel',
    name: '@nimiplatform/sdk-adapter-vercel-ai',
    license: 'Apache-2.0',
    href: 'https://github.com/nimiplatform/nimi/tree/main/sdks/typescript/adapters/vercel-ai',
  },
  {
    id: 'kit',
    name: '@nimiplatform/kit',
    license: 'MIT',
    href: 'https://github.com/nimiplatform/nimi/tree/main/kit',
  },
  {
    id: 'spec',
    name: '.nimi/spec',
    license: 'CC-BY-4.0',
    href: 'https://github.com/nimiplatform/nimi/tree/main/.nimi/spec',
  },
];

export type LaunchpadPrompts = {
  readonly audit: string;
  readonly adapt: string;
  readonly create: string;
};

// Kept verbatim with docs/start/develop-with-ai.md and docs/zh/start/develop-with-ai.md.
export const LAUNCHPAD_PROMPTS: Readonly<Record<LandingLocale, LaunchpadPrompts>> = {
  zh: {
    audit: '请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，对当前仓库做一次严格只读的接入可行性评估。\n\n不要修改文件，不要安装依赖。告诉我哪些功能适合接入 Nimi、哪些原有部分可以保留（界面、账号、存储、非 AI 服务、许可证）、存在哪些真实平台缺口或取舍，以及建议先从哪一个最小可验证场景切入。',
    adapt: '请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，将当前项目接入 Nimi。\n\n保留原有产品功能、界面、用户数据、账号体系与开源许可证；优先使用 Nimi 提供的公共能力完成适配，并在真实运行中验证核心流程。\n\n我的其他要求（可选）：[例如：先适配字幕转写 / 保留原有本地数据库]',
    create: '请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，然后在当前目录帮我创建一款 Nimi 应用。\n\n我的想法是：[描述你想做的软件和最核心的用户体验]\n\n请完成开发，并尽可能在真实环境中验证核心功能。',
  },
  en: {
    audit: 'Read https://docs.nimi.ai/agent and do a strictly read-only feasibility assessment of integrating this repository with Nimi.\n\nDo not modify files or install packages. Tell me what maps cleanly onto Nimi, what stays untouched (UI, accounts, storage, non-AI services, license), any real platform gaps or trade-offs, and the smallest first verifiable workflow to adapt.',
    adapt: "Read https://docs.nimi.ai/agent and adapt this project to Nimi.\n\nKeep the existing product features, UI, user data, accounts, and license intact. Route AI through Nimi's public capabilities and verify the adapted workflow in a real run.\n\nExtra requirements (optional): [e.g., adapt subtitle transcription first / keep existing local database]",
    create: 'Read https://docs.nimi.ai/agent, then create a new Nimi App in this directory.\n\nWhat I want to build: [Describe your app and the main thing a user should be able to do]\n\nFinish the implementation and verify the core workflow as completely as you can in a real environment.',
  },
};

export type DepthCardCopy = {
  readonly label: string;
  readonly value: string;
  readonly tone: 'jade' | 'slate' | 'amber';
};

export type DualWindowBook = {
  readonly id: string;
  readonly tag: string;
  readonly title: string;
  readonly active?: boolean;
};

export type DualWindowCopy = {
  readonly stepTag: string;
  readonly title: string;
  readonly lead: string;
  readonly regionLabel: string;
  readonly originHost: string;
  readonly originBadge: string;
  readonly originCaption: string;
  readonly branchCaption: string;
  readonly windowA: {
    readonly userTag: string;
    readonly title: string;
    readonly statusBadge: string;
    readonly libraryHeading: string;
    readonly modeAriaLabel: string;
    readonly summarizeButton: string;
    readonly summarizingButton: string;
    readonly illustrativeBadge: string;
    readonly books: readonly [DualWindowBook, DualWindowBook, DualWindowBook];
    readonly modes: Readonly<Record<UserAModelMode, {
      readonly label: string;
      readonly routeBadge: string;
      readonly runtimeTitle: string;
      readonly detail: string;
      readonly hops: readonly [string, string, string, string];
      readonly summaryTitle: string;
      readonly summaryText: string;
    }>>;
  };
  readonly windowB: {
    readonly userTag: string;
    readonly title: string;
    readonly modeAriaLabel: string;
    readonly guest: {
      readonly toggleLabel: string;
      readonly statusBadge: string;
      readonly libraryHeading: string;
      readonly actionButton: string;
      readonly runtimeTitle: string;
      readonly routeBadge: string;
      readonly detail: string;
      readonly books: readonly [DualWindowBook, DualWindowBook, DualWindowBook];
    };
    readonly connected: {
      readonly toggleLabel: string;
      readonly statusBadge: string;
      readonly libraryHeading: string;
      readonly actionButton: string;
      readonly runtimeTitle: string;
      readonly routeBadge: string;
      readonly detail: string;
      readonly books: readonly [DualWindowBook, DualWindowBook, DualWindowBook];
    };
  };
  readonly coexistBadge: string;
  readonly coexistText: string;
};

export type Matrix2DCopy = {
  readonly stepTag: string;
  readonly title: string;
  readonly lead: string;
  readonly modeAriaLabel: string;
  readonly scaleAriaLabel: string;
  readonly modes: Readonly<Record<MatrixMode, string>>;
  readonly assumption: string;
  readonly apps: readonly [string, string, string];
  readonly users: readonly [string, string, string];
  readonly overflowLabel: string;
  readonly legacy: {
    readonly badge: string;
    readonly title: string;
    readonly infraLabel: string;
    readonly runsUnit: string;
    readonly hubLabel: string;
    readonly axisNote: string;
    readonly notes: readonly [string, string, string, string];
  };
  readonly coexist: {
    readonly badge: string;
    readonly title: string;
    readonly horizontalTitle: string;
    readonly horizontalFormula: string;
    readonly horizontalTotalPrefix: string;
    readonly horizontalTotalSuffix: string;
    readonly runtimeCloud: string;
    readonly runtimeHybrid: string;
    readonly verticalTitle: string;
    readonly verticalSubtitle: string;
    readonly verticalPillars: readonly [
      { readonly title: string; readonly detail: string },
      { readonly title: string; readonly detail: string },
      { readonly title: string; readonly detail: string },
    ];
    readonly hardwareNote: string;
    readonly notes: readonly [string, string, string, string];
  };
};

export type OrbitSatelliteCopy = {
  readonly id: OrbitSatelliteId;
  readonly label: string;
  readonly sublabel: string;
  readonly contract: string;
  readonly tone: 'jade' | 'amber' | 'sky' | 'violet';
  readonly unlockedAt: OrbitStepIndex;
  readonly isPrivateIsolated?: boolean;
};

export type OrbitStepCopy = {
  readonly id: OrbitStepIndex;
  readonly step: '01' | '02' | '03' | '04';
  readonly shortLabel: string;
  readonly title: string;
  readonly detail: string;
  readonly flowLine: string;
  readonly outputLabel: string;
  readonly outputPreview: string;
  readonly contractBadge: string;
  readonly note?: string;
  readonly isPrivacyNote?: boolean;
  readonly attachedIds: readonly OrbitSatelliteId[];
};

export type ReaderOrbitCopy = {
  readonly stepTag: string;
  readonly scenarioBadge: string;
  readonly title: string;
  readonly lead: string;
  readonly selectorAriaLabel: string;
  readonly stagePrefix: string;
  readonly centerNode: {
    readonly label: string;
    readonly sublabel: string;
  };
  readonly hubNode: {
    readonly label: string;
    readonly sublabel: string;
  };
  readonly satellites: readonly [
    OrbitSatelliteCopy,
    OrbitSatelliteCopy,
    OrbitSatelliteCopy,
    OrbitSatelliteCopy,
  ];
  readonly steps: readonly [OrbitStepCopy, OrbitStepCopy, OrbitStepCopy, OrbitStepCopy];
};

export type ProofSourceLink = {
  readonly label: string;
  readonly href: string;
};

export type ProofCaseItem = {
  readonly id: 'readest' | 'pdfmathtranslate' | 'harness' | 'remote-runtime-web';
  readonly icon: ProofIconId;
  readonly name: string;
  readonly badge: string;
  readonly accent: 'jade' | 'amber' | 'sky' | 'violet';
  readonly tilt: number;
  readonly summary: string;
  readonly links: readonly ProofSourceLink[];
};

export type CalloutPillar = {
  readonly id: string;
  readonly number: string;
  readonly title: string;
  readonly body: string;
};

export type EcosystemMarqueeApp = {
  readonly name: string;
  readonly tag: string;
};

export type DevelopersPageCopy = {
  readonly metaTitle: string;
  readonly metaDescription: string;
  readonly hero: {
    readonly eyebrow: string;
    readonly titleLines: readonly [string, string];
    readonly lead: string;
    readonly primaryCta: string;
    readonly secondaryCta: string;
    readonly scrollCue: string;
    readonly depthCards: readonly [DepthCardCopy, DepthCardCopy, DepthCardCopy];
  };
  readonly dualWindow: DualWindowCopy;
  readonly matrix2d: Matrix2DCopy;
  readonly readerOrbit: ReaderOrbitCopy;
  readonly callout: {
    readonly eyebrow: string;
    readonly title: string;
    readonly pillars: readonly [CalloutPillar, CalloutPillar, CalloutPillar];
  };
  readonly splitZ: {
    readonly eyebrow: string;
    readonly title: string;
    readonly caption: string;
    readonly ribbonText: string;
    readonly fileName: string;
    readonly badge: string;
    readonly copyButton: string;
    readonly copiedButton: string;
    readonly copyFailedButton: string;
  };
  readonly proof: {
    readonly eyebrow: string;
    readonly title: string;
    readonly body: string;
    readonly sourceActionLabel: string;
    readonly keepTitle: string;
    readonly keepItems: readonly [string, string, string];
    readonly limitsTitle: string;
    readonly limitsItems: readonly [string, string, string];
    readonly platformLinkLabel: string;
    readonly cases: readonly [ProofCaseItem, ProofCaseItem, ProofCaseItem, ProofCaseItem];
  };
  readonly marquee: {
    readonly label: string;
    readonly topApps: readonly EcosystemMarqueeApp[];
  };
  readonly launchpad: {
    readonly eyebrow: string;
    readonly title: string;
    readonly body: string;
    readonly tabsAriaLabel: string;
    readonly codeFlavorAriaLabel: string;
    readonly tabs: Readonly<Record<LaunchpadTab, string>>;
    readonly badges: Readonly<Record<LaunchpadTab, string>>;
    readonly hints: Readonly<Record<LaunchpadTab, string>>;
    readonly codeFlavors: Readonly<Record<CodeFlavor, string>>;
    readonly copyButton: string;
    readonly copiedButton: string;
    readonly copyFailedButton: string;
    readonly copyError: string;
    readonly guides: {
      readonly aiGuide: string;
      readonly agent: string;
      readonly manual: string;
      readonly catalog: string;
      readonly github: string;
      readonly discord: string;
    };
    readonly toolchainLabel: string;
    readonly closingWordmark: string;
    readonly closingCaption: string;
  };
};

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-positioning
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-owner-boundary
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-supported-completeness
export const DEVELOPERS_PAGE_COPY: Readonly<Record<LandingLocale, DevelopersPageCopy>> = {
  zh: {
    metaTitle: '假如每个用户，都已经拥有自己的后端？ · 开发者 | Nimi',
    metaDescription: '你专注做好软件本身，每位用户自带云端或本地模型、私有存储与授权应用；与你现有的业务服务器自然共存。',
    hero: {
      eyebrow: 'Nimi 开发者',
      titleLines: ['假如每个用户，', '都已经拥有自己的后端？'],
      lead: '你专注做好软件本身——用户自带云端或本地模型、私有存储与授权应用，不必先经营一家算力公司。',
      primaryCta: '用 AI 评估接入',
      secondaryCta: '看它如何运转',
      scrollCue: '向下探索',
      depthCards: [
        { label: '同一份静态网页', value: 'reader.nimi.xyz', tone: 'jade' },
        { label: '零密钥硬编码', value: "slotId: 'main'", tone: 'slate' },
        { label: '无需本地显卡', value: '纯云端或本地按需', tone: 'amber' },
      ],
    },
    dualWindow: {
      stepTag: '01 · 交互示意',
      title: '同一个网址，连向两个完全独立的个人后端',
      lead: '两位读者打开同一份公开前端 reader.nimi.xyz。作者服务器上不存任何人的书库或密钥，两个窗口各自连接对应用户的个人后端。',
      regionLabel: '双窗口个人后端演示：reader.nimi.xyz',
      originHost: 'reader.nimi.xyz',
      originBadge: '公开静态前端 · 交互示意',
      originCaption: '作者不存任何用户的书库、笔记或模型密钥',
      branchCaption: '同一份页面代码 → 各自连接自己的个人后端',
      windowA: {
        userTag: '用户 A',
        title: '用户 A 的浏览器',
        statusBadge: '已连本机 PC Runtime',
        libraryHeading: '用户 A 的私密书库',
        modeAriaLabel: '切换用户 A 的推理方式',
        summarizeButton: '总结这一章',
        summarizingButton: '任务流经个人后端…',
        illustrativeBadge: '交互示意数据',
        books: [
          { id: 'ch4', tag: '历史', title: '《大河迁徙史》第 4 章', active: true },
          { id: 'novel', tag: '小说', title: '《群星尽头》人物批注', active: false },
          { id: 'essay', tag: '随笔', title: '个人读书摘录 2026', active: false },
        ],
        modes: {
          local: {
            label: '本地模型',
            routeBadge: '本机推理 · 数据不离机',
            runtimeTitle: '用户 A 的 PC Runtime',
            detail: '摘要与问答在用户 A 的主电脑执行，私密批注全程不离开设备。',
            hops: ['第 4 章正文', '用户 A Runtime', '本机模型权重', '返回本章摘要'],
            summaryTitle: '本章摘要（本机模型 · 示意）',
            summaryText: '第 4 章记录了河道改道后商路南移的三条线索；全文与批注均在用户 A 电脑内完成推理，未上传外部服务器。',
          },
          cloud: {
            label: '云端服务',
            routeBadge: '用户 A 自配云端额度',
            runtimeTitle: '用户 A 的 PC Runtime',
            detail: '由用户 A 的 Runtime 转发至其自配云端模型，网页代码零接触 API Key。',
            hops: ['第 4 章正文', '用户 A Runtime', '自配云端模型', '返回本章摘要'],
            summaryTitle: '本章摘要（自配云端 · 示意）',
            summaryText: '由用户 A 自配云端模型返回：第 4 章梳理了河道变迁与市镇兴衰的因果链；凭据由 Runtime 托管，应用不接触原始密钥。',
          },
        },
      },
      windowB: {
        userTag: '用户 B',
        title: '用户 B 的浏览器',
        modeAriaLabel: '切换用户 B 的连接状态',
        guest: {
          toggleLabel: '访客模式',
          statusBadge: '未登录访客 · guest-preview',
          libraryHeading: '公开示例书单（免登录可读）',
          actionButton: '连接我的 Nimi',
          runtimeTitle: '尚未连接个人后端（访客态）',
          routeBadge: '清单默认需登录 · 可选开启访客预览',
          detail: '托管网页默认 auth-required；开启 guest-preview 后访客可先浏览公开书单，点 AI 或私人书库时再登录。',
          books: [
            { id: 'sample-1', tag: '公开示例', title: '《开放 Web 协议简史》试读' },
            { id: 'sample-2', tag: '公开示例', title: '《数字排版指南》公开节选' },
            { id: 'sample-3', tag: '公开示例', title: '阅读器快速体验样章' },
          ],
        },
        connected: {
          toggleLabel: '已连接 · 纯云端',
          statusBadge: '已连用户 B 的 Runtime · 纯云端',
          libraryHeading: '用户 B 的私密论文与技术笔记',
          actionButton: '切回访客模式',
          runtimeTitle: '用户 B 的 PC Runtime（纯云端配置）',
          routeBadge: '纯云端 · 无需本地显卡',
          detail: '无需昂贵本地显卡，直接调用用户 B 自配的云端模型服务；若遇到 local_only 槽位或仅本地能力，可按需再启本机模型。',
          books: [
            { id: 'paper-1', tag: '论文', title: 'Raft 共识算法精读批注（PDF）' },
            { id: 'paper-2', tag: '技术笔记', title: '架构评审与基准压测记录' },
            { id: 'paper-3', tag: '待读', title: '多模态检索综述 2026' },
          ],
        },
      },
      coexistBadge: '自有服务器照常共存',
      coexistText: '团队批注、商业账号与付费订阅仍留在你自己的服务器上，与每位用户的个人后端各司其职。',
    },
    matrix2d: {
      stepTag: '02 · 规模与共存',
      title: '当十万人开始使用你的应用，他们也带来了十万套运行环境',
      lead: '不必抛弃你现有的后端。共享内容、团队协作和商业付费照常留在你的服务器上，最消耗算力和最敏感的个人 AI 任务交由每位用户的运行环境执行。',
      modeAriaLabel: '切换架构对比模式',
      scaleAriaLabel: '选择用户规模',
      modes: {
        legacy: '传统单一纵向 (1:M)',
        coexist: '二维共存：横向个人后端 + 纵向自有服务',
      },
      assumption: '按每人每天 10 次 AI 任务测算，不虚构模型单价，只看任务落在哪运行',
      apps: ['阅读器', '翻译器', '编辑器'],
      users: ['用户 A', '用户 B', '用户 C'],
      overflowLabel: '其余用户',
      legacy: {
        badge: '传统单一纵向 · 1:M',
        title: '每款应用独自接住全部用户的推理任务与密钥',
        infraLabel: '落在你运维的服务器上',
        runsUnit: '次任务 / 天',
        hubLabel: '开发者服务器与密钥库',
        axisNote: '每款产品各建一套算力集群、账单系统与私密文件存储',
        notes: [
          '1 位用户 · 每天 10 次任务：一台服务器配一个模型 Key 就能先跑通原型。',
          '100 位用户 · 每天 1,000 次任务：多模态调用开始放大费用波动，通常要提前建限流、计费或让用户手填 Key。',
          '10,000 位用户 · 每天 100,000 次任务：十万级日调用让推理支出、防刷风控和私密文件保管都汇聚到你的服务器。',
          '100,000 位用户 · 每天 1,000,000 次任务：百万级日任务迫使团队把大量精力投入算力扩容与账单风险控制。',
        ],
      },
      coexist: {
        badge: '二维共存 · 横向个人后端 + 纵向自有服务',
        title: '个人 AI 沿用户横向分散，共享业务留在你的纵向服务',
        horizontalTitle: '横向 · 用户个人后端',
        horizontalFormula: '每人 10 次 / 天 · 在各自 Runtime 执行',
        horizontalTotalPrefix: '分散至',
        horizontalTotalSuffix: '套个人后端',
        runtimeCloud: '纯云端',
        runtimeHybrid: '本地 / 云端',
        verticalTitle: '纵向 · 你的自有服务器（自由保留）',
        verticalSubtitle: '共享内容、多人协作与商业化由你掌控',
        verticalPillars: [
          { title: '共享内容与目录', detail: '公开作品、评论与社区' },
          { title: '团队实时协作', detail: '组织权限与共享文档状态' },
          { title: '商业账号与付费', detail: '会员体系、订阅与结算' },
        ],
        hardwareNote: '无需昂贵本地显卡：用户可用自有云端模型，或按需启用本地模型（local_only 槽位与仅本地能力仍在本机执行）。',
        notes: [
          '1 位用户 · 10 次任务落在对方自己的 Runtime：你的源码不写死模型地址，也不接触原始 API Key。',
          '100 位用户 · 1,000 次任务分散到 100 套个人后端：先专注把软件做好，不必为了算力账单被迫提前上付费墙。',
          '10,000 位用户 · 100,000 次任务分散到 10,000 套个人后端：你的自有服务器只需服务多人共享部分，负载稳定可控。',
          '100,000 位用户 · 1,000,000 次任务继续按人分散：增长带来的算力消耗不压垮独立团队，商业化节奏由你自己决定。',
        ],
      },
    },
    readerOrbit: {
      stepTag: '03 · 应用协作',
      scenarioBadge: '协作场景示意 · 步骤 02–04 基于公开 Integration 与 agent.work 契约',
      title: '用户安装的下一款软件，也可能让你的软件更好用',
      lead: '还是同一款轻量阅读器，无需把 PDF 翻译器、语音引擎和对话助手全塞进一个包里。用户每在个人后端多授权一项能力，阅读器就能自然长出新用法。',
      selectorAriaLabel: '按步骤查看阅读器协作演进',
      stagePrefix: '步骤',
      centerNode: {
        label: '阅读器',
        sublabel: '同一份应用代码',
      },
      hubNode: {
        label: '个人 Runtime',
        sublabel: '授权审批与路由',
      },
      satellites: [
        {
          id: 'model',
          label: '自选模型',
          sublabel: '云端或本地槽位',
          contract: 'runtime.consume',
          tone: 'jade',
          unlockedAt: 0,
        },
        {
          id: 'translator',
          label: 'PDFMathTranslate',
          sublabel: '保留公式双语翻译',
          contract: 'integration.consume',
          tone: 'amber',
          unlockedAt: 1,
        },
        {
          id: 'voice',
          label: '语音合成',
          sublabel: '把译文转为可听音频',
          contract: 'audio.synthesize',
          tone: 'sky',
          unlockedAt: 2,
        },
        {
          id: 'companion',
          label: 'AI 伙伴',
          sublabel: '确认简报 · 私聊隔离',
          contract: 'agent.work',
          tone: 'violet',
          unlockedAt: 3,
          isPrivateIsolated: true,
        },
      ],
      steps: [
        {
          id: 0,
          step: '01',
          shortLabel: '自选模型',
          title: '先接上用户已配好的云端或本地模型',
          detail: '阅读器只声明文本槽位，直接用用户自选的云端或本地模型完成章节摘要和划词问答，零 API Key 硬编码。',
          flowLine: '阅读器 → 个人 Runtime → 用户自选模型',
          outputLabel: '论文变化（示意）',
          outputPreview: '《Raft 共识算法》第 5 节 → 3 条核心要点摘要，直接回显在阅读器侧边栏。',
          contractBadge: 'runtime.consume',
          attachedIds: ['model'],
        },
        {
          id: 1,
          step: '02',
          shortLabel: '+ PDF 翻译',
          title: '用户装上 PDFMathTranslate，阅读器直接调用公式翻译',
          detail: '不用在阅读器里重造公式排版解析器：经用户授权，直接调用本机 PDFMathTranslate 输出保留公式的双语译文。',
          flowLine: '阅读器 ↔ 个人 Runtime → PDFMathTranslate',
          outputLabel: '论文变化（示意）',
          outputPreview: '英文原版 PDF → 保留数学公式与双栏排版的逐段中英对照译文。',
          contractBadge: 'integration.consume',
          attachedIds: ['model', 'translator'],
        },
        {
          id: 2,
          step: '03',
          shortLabel: '+ 语音合成',
          title: '再接入语音合成，把外文论文直接变成可听音频',
          detail: '翻译后的论文片段顺手送入语音合成槽位，阅读器自然获得“听论文”体验，却不必内置庞大的语音引擎。',
          flowLine: '外文论文 → PDF 翻译 → 语音合成音频',
          outputLabel: '论文变化（示意）',
          outputPreview: '译文核心段落 → 经 audio.synthesize 生成 04:18 双语精读音频，可边通勤边听。',
          contractBadge: 'Integration + audio.synthesize',
          note: '协作示意：展示基于公开 Integration 与能力槽位的多步组合形态，具体串联由应用按需编排。',
          isPrivacyNote: false,
          attachedIds: ['model', 'translator', 'voice'],
        },
        {
          id: 3,
          step: '04',
          shortLabel: '+ AI 伙伴',
          title: '邀请熟悉的 AI 伙伴带着确认简报协办全流程',
          detail: '用户确认简报后，熟悉的 AI 伙伴经由 agent.work 协助串联“选论文 → 翻译 → 生成音频”，私密聊天记录与业务应用严格隔离。',
          flowLine: '用户确认简报 → AI 伙伴协办三项能力 → 仅向阅读器返回任务结果',
          outputLabel: '论文变化（示意）',
          outputPreview: '3 篇待读论文 → 自动完成摘要、双语翻译与音频打包并回传阅读器书架。',
          contractBadge: 'agent.work',
          note: '隐私边界：阅读器只收到该任务的工作产出，无法读取用户与伙伴的私密聊天记录或长期记忆库。',
          isPrivacyNote: true,
          attachedIds: ['model', 'translator', 'voice', 'companion'],
        },
      ],
    },
    callout: {
      eyebrow: '三个务实前提',
      title: '不用重写现有技术栈，也不挑用户电脑配置',
      pillars: [
        {
          id: 'no-gpu',
          number: '01',
          title: '纯云端就能起步，无需本地显卡',
          body: '用户可直接使用自己的云端模型服务，按需再启用本地模型（local_only 槽位与仅本地能力仍在本机执行）。',
        },
        {
          id: 'guest-first',
          number: '02',
          title: '网页可先免登录试逛，用 AI 时再连',
          body: '桌面 PC Runtime 始终保持登录；托管网页 {slug}.nimi.xyz 默认 auth-required，按需声明 guest-preview 即可先浏览再连接。',
        },
        {
          id: 'keep-backend',
          number: '03',
          title: '自由保留你现有的业务服务器',
          body: '独立域名、账号体系、团队协同数据库与付费结算照常留在你手里，只把重算力与私密文件交给用户端。',
        },
      ],
    },
    splitZ: {
      eyebrow: '极轻接入层',
      title: '告别密钥配置页，告别十家模型商 SDK',
      caption: '未登录时安全留空并引导打开 Nimi Center，用户连接后按槽位调用其自选模型，把真实笔记直接交给用户端推理。',
      ribbonText: 'PUBLIC FRONTEND  ·  PERSONAL BACKEND  ·  OPEN INTEROP  ·  ZERO API KEYS  ·  ',
      fileName: 'summarize-notes.ts',
      badge: '真实输入 · 访客安全 · 零密钥',
      copyButton: '复制代码',
      copiedButton: '已复制',
      copyFailedButton: '复制失败',
    },
    proof: {
      eyebrow: '真实代码与边界',
      title: '不是概念原型，点开公开仓库直接看源码',
      body: '下面四份真实代码覆盖了跨应用能力开放、双向工具调用，以及保留网站自有账号与数据库的混合站点。',
      sourceActionLabel: '查看 GitHub 源码',
      keepTitle: '接入后你始终保留',
      keepItems: [
        '独立 GitHub 仓库、原有前端框架与交互设计',
        '自有数据格式、非 AI 业务服务器与商业账号体系',
        '原项目开源许可证与自有 HTTPS 域名',
      ],
      limitsTitle: '需要提前了解的边界',
      limitsItems: [
        '远程 Web / Android 连主电脑需主电脑在线且网络支持直连（当前尚无云端中继）',
        '桌面 PC Runtime 始终保持登录；{slug}.nimi.xyz 托管网页默认 auth-required，访客预览（guest-preview）需清单显式开启',
        '上架公开应用目录的原生与第三方适配应用，须提供开源仓库与不可变 GitHub Release',
      ],
      platformLinkLabel: '查看 Nimi 平台能力与隐私架构',
      cases: [
        {
          id: 'readest',
          icon: 'book',
          name: 'Readest',
          badge: '开放本机书库',
          accent: 'jade',
          tilt: -1.4,
          summary: '保留独立阅读器体验，通过 integration.provide 向授权网页端开放本机书库检索与读取。',
          links: [
            {
              label: 'library-provider.ts',
              href: 'https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts',
            },
            {
              label: 'library-integration.ts',
              href: 'https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts',
            },
          ],
        },
        {
          id: 'pdfmathtranslate',
          icon: 'languages',
          name: 'PDFMathTranslate',
          badge: '开放论文翻译',
          accent: 'amber',
          tilt: 1.5,
          summary: '将保留公式与版面的双语 PDF 翻译封装为标准操作，让其他授权应用直接复用。',
          links: [
            {
              label: 'document-provider.ts',
              href: 'https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts',
            },
          ],
        },
        {
          id: 'harness',
          icon: 'terminal',
          name: 'Nimi Harness',
          badge: '双向消费与开放',
          accent: 'sky',
          tilt: -1.2,
          summary: '既发现并调用其他应用的已授权工具，也向外部授权客户端开放自身的任务会话。',
          links: [
            {
              label: 'integration-tools.ts',
              href: 'https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts',
            },
            {
              label: 'session-provider.ts',
              href: 'https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts',
            },
          ],
        },
        {
          id: 'remote-runtime-web',
          icon: 'globe',
          name: 'remote-runtime-web',
          badge: '自托管混合站点',
          accent: 'violet',
          tilt: 1.3,
          summary: '官方参考站点：保留网站自有账号与 SQLite 后端，浏览器经 WebRTC 直连访客主电脑完成生成。',
          links: [
            {
              label: 'examples/remote-runtime-web',
              href: 'https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web',
            },
          ],
        },
      ],
    },
    marquee: {
      label: '真实生态应用与开源工具链',
      topApps: [
        { name: 'Readest', tag: '阅读器' },
        { name: 'PDFMathTranslate', tag: '公式翻译' },
        { name: 'Nimi Harness', tag: '工作区执行体' },
        { name: 'Open Notebook', tag: '研究笔记' },
        { name: 'NoteGen', tag: '写作笔记' },
        { name: 'VideoLingo', tag: '视频配音' },
        { name: 'OpenMontage', tag: '视频剪辑' },
        { name: 'Overtone', tag: '音频创作' },
        { name: 'Vane', tag: '研究检索' },
        { name: '织羽', tag: '对话与世界' },
        { name: 'Nimi Avatar', tag: '桌面虚拟形象' },
        { name: 'remote-runtime-web', tag: '自托管参考' },
      ],
    },
    launchpad: {
      eyebrow: '用 AI 开始开发',
      title: '选择任务，把提示词交给你的 AI 编程工具',
      body: '@nimiplatform/app-tools 随版本提供 nimi-app-lifecycle 生命周期技能与静态检查（nimi-app check）。复制提示词贴给 Claude Code、Codex、Cursor 或 Antigravity，即可零改动评估、适配已有仓库或从零创建。',
      tabsAriaLabel: '切换 AI 启动方式',
      codeFlavorAriaLabel: '切换代码示例风格',
      tabs: {
        audit: '只读评估',
        adapt: '适配已有项目',
        create: '从零创建',
        code: '代码示例',
      },
      badges: {
        audit: '零改代码 · 无需先装 Home',
        adapt: '保留原界面、数据与许可证',
        create: '自动读官方技能 · 选最简形态',
        code: '含真实输入 · 访客空安全',
      },
      hints: {
        audit: '在任意自有仓库或开源项目中直接粘贴：不修改文件、不安装依赖，先看清可保留项、平台缺口与最小切入点。',
        adapt: '在项目根目录粘贴：保留现有功能、数据、账号与许可证，将 AI 调用迁移至 Nimi 公共能力并实机验证。',
        create: '在空目录中粘贴：Agent 会读取 /zh/agent 定位官方创建指南，选定合适的运行端与槽位并完成验证。',
        code: '先声明并配置名为 main 的 text.generate 槽位。调用时若 shell.scope 为空，请在 Nimi Center 登录或连接电脑。',
      },
      codeFlavors: {
        sdk: 'SDK',
        vercel: 'Vercel AI',
      },
      copyButton: '复制内容',
      copiedButton: '已复制',
      copyFailedButton: '复制失败',
      copyError: '无法写入剪贴板，请手动选中上方内容复制。',
      guides: {
        aiGuide: '打开完整 AI 开发指南',
        agent: 'Agent 引导协议 (/zh/agent)',
        manual: '手工快速上手',
        catalog: '浏览应用生态目录',
        github: 'GitHub 开源仓库',
        discord: 'Discord 社区',
      },
      toolchainLabel: '开源工具链与协议源码',
      closingWordmark: '从每个人的后端开始创造。',
      closingCaption: 'Nimi · 开源个人后端与应用生态',
    },
  },
  en: {
    metaTitle: 'What if every user already had a backend? · Developers | Nimi',
    metaDescription: 'Ship your frontend and business servers while each user brings their own cloud or local models, private storage, and authorized apps.',
    hero: {
      eyebrow: 'For Developers',
      titleLines: ['What if every user', 'already had a backend?'],
      lead: 'Ship your frontend—each user brings their own models, private storage, and authorized peer apps.',
      primaryCta: 'Start with AI',
      secondaryCta: 'See how it works',
      scrollCue: 'Scroll to explore',
      depthCards: [
        { label: 'One static frontend', value: 'reader.nimi.xyz', tone: 'jade' },
        { label: 'Zero raw API keys', value: "slotId: 'main'", tone: 'slate' },
        { label: 'No GPU barrier', value: 'Cloud or local on demand', tone: 'amber' },
      ],
    },
    dualWindow: {
      stepTag: '01 · Interactive Demo',
      title: 'One public URL, two completely separate personal backends',
      lead: 'Two readers open the exact same static site at reader.nimi.xyz. The author stores nobody’s books or keys—each browser connects directly to that person’s own backend.',
      regionLabel: 'Two-window personal backend demo: reader.nimi.xyz',
      originHost: 'reader.nimi.xyz',
      originBadge: 'Shared static frontend · Interactive demo',
      originCaption: 'Zero user libraries, private notes, or API keys stored by the author',
      branchCaption: 'Same frontend code → each visitor connects to their own backend',
      windowA: {
        userTag: 'User A',
        title: 'User A’s browser',
        statusBadge: 'Connected to PC Runtime',
        libraryHeading: 'User A’s private library',
        modeAriaLabel: 'Switch User A’s model route',
        summarizeButton: 'Summarize chapter',
        summarizingButton: 'Running on personal backend…',
        illustrativeBadge: 'Illustrative demo data',
        books: [
          { id: 'ch4', tag: 'History', title: 'River Migrations · Ch. 4', active: true },
          { id: 'novel', tag: 'Novel', title: 'Edge of Stars · Notes', active: false },
          { id: 'essay', tag: 'Essays', title: 'Personal Highlights 2026', active: false },
        ],
        modes: {
          local: {
            label: 'Local model',
            routeBadge: 'On-device · stays local',
            runtimeTitle: 'User A’s PC Runtime',
            detail: 'Summaries and Q&A run directly on User A’s primary PC without uploading private notes.',
            hops: ['Ch. 4 text', 'User A Runtime', 'Local weights', 'Summary returned'],
            summaryTitle: 'Chapter summary (local model · illustrative)',
            summaryText: 'Chapter 4 traces three trade shifts caused by river diversions. The full chapter and notes stayed on User A’s computer throughout.',
          },
          cloud: {
            label: 'Cloud service',
            routeBadge: 'User A’s own cloud quota',
            runtimeTitle: 'User A’s PC Runtime',
            detail: 'User A’s Runtime routes requests to their configured cloud model; the web app never sees raw keys.',
            hops: ['Ch. 4 text', 'User A Runtime', 'User’s cloud API', 'Summary returned'],
            summaryTitle: 'Chapter summary (cloud model · illustrative)',
            summaryText: 'Returned via User A’s configured cloud service: Chapter 4 links river shifts to port decline. Runtime holds credentials so app code never touches keys.',
          },
        },
      },
      windowB: {
        userTag: 'User B',
        title: 'User B’s browser',
        modeAriaLabel: 'Switch User B’s connection state',
        guest: {
          toggleLabel: 'Guest mode',
          statusBadge: 'Signed-out visitor · guest-preview',
          libraryHeading: 'Public sample shelf (no sign-in needed)',
          actionButton: 'Connect my Nimi',
          runtimeTitle: 'No personal backend connected',
          routeBadge: 'Defaults to auth-required · guest-preview is opt-in',
          detail: 'Hosted Web defaults to auth-required; opting into guest-preview lets visitors browse public shelves first and sign in only for Nimi AI or private data.',
          books: [
            { id: 'sample-1', tag: 'Public sample', title: 'A Short History of Open Web Protocols' },
            { id: 'sample-2', tag: 'Public sample', title: 'Field Guide to Digital Typography' },
            { id: 'sample-3', tag: 'Public sample', title: 'Reader Starter Walkthrough' },
          ],
        },
        connected: {
          toggleLabel: 'Connected · Cloud-only',
          statusBadge: 'Connected to User B · Cloud-only',
          libraryHeading: 'User B’s private papers & tech notes',
          actionButton: 'Back to guest view',
          runtimeTitle: 'User B’s PC Runtime (cloud-only · no GPU)',
          routeBadge: 'Cloud-only · No local GPU needed',
          detail: 'No expensive local GPU required—runs on User B’s own cloud model services, with local models available on demand (local_only slots and local-only capabilities stay on device).',
          books: [
            { id: 'paper-1', tag: 'Paper', title: 'Raft Consensus · Annotated PDF' },
            { id: 'paper-2', tag: 'Tech notes', title: 'Architecture Review & Benchmarks' },
            { id: 'paper-3', tag: 'Queue', title: 'Multimodal Retrieval Survey 2026' },
          ],
        },
      },
      coexistBadge: 'Your own servers fit right in',
      coexistText: 'Keep team comments, accounts, and paid plans on your own servers alongside each user’s personal backend.',
    },
    matrix2d: {
      stepTag: '02 · Scale & Coexistence',
      title: 'When 100,000 people use your app, they bring 100,000 runtimes with them',
      lead: 'You do not have to abandon your existing backend. Keep shared content, team collaboration, and billing on your own servers while personal AI tasks execute on each user’s Runtime.',
      modeAriaLabel: 'Switch architecture comparison view',
      scaleAriaLabel: 'Select user scale',
      modes: {
        legacy: 'Single vertical stack (1:M)',
        coexist: '2D coexistence: Personal Runtimes + Your Servers',
      },
      assumption: 'Calculated at 10 AI tasks/user/day—no assumed model pricing, showing only where tasks execute',
      apps: ['Reader', 'Translator', 'Editor'],
      users: ['User A', 'User B', 'User C'],
      overflowLabel: 'more users',
      legacy: {
        badge: 'Single vertical · 1:M',
        title: 'Every user’s AI runs and credentials converge on your servers',
        infraLabel: 'Runs on infrastructure you operate',
        runsUnit: 'runs / day',
        hubLabel: 'Developer-operated servers & key vault',
        axisNote: 'Each product operates its own compute cluster, billing system, and private file vault',
        notes: [
          '1 user · 10 daily runs: one server and one provider key are easy to start with.',
          '100 users · 1,000 daily runs: multimodal jobs create usage spikes, pushing you into quotas, billing, or BYOK forms early.',
          '10,000 users · 100,000 daily runs: AI costs as usage grows, abuse controls, and private file custody all land on your servers.',
          '100,000 users · 1,000,000 daily runs: a million daily runs turns a focused software team into full-time compute operations.',
        ],
      },
      coexist: {
        badge: '2D coexistence · Personal Runtimes + Your Servers',
        title: 'Personal AI spreads horizontally per user; shared business state stays vertical',
        horizontalTitle: 'Horizontal · Personal Runtimes',
        horizontalFormula: '10 runs/day each · executed per user',
        horizontalTotalPrefix: 'Spread across',
        horizontalTotalSuffix: 'personal Runtimes',
        runtimeCloud: 'Cloud-only',
        runtimeHybrid: 'Local / cloud',
        verticalTitle: 'Vertical · Your own servers (keep what you choose)',
        verticalSubtitle: 'Shared content, collaboration, and monetization stay yours',
        verticalPillars: [
          { title: 'Shared content', detail: 'Public catalogs, comments & feeds' },
          { title: 'Team collaboration', detail: 'Org roles & shared workspace state' },
          { title: 'Accounts & billing', detail: 'Subscriptions, seats & licensing' },
        ],
        hardwareNote: 'No expensive local GPU required: users can run on their own cloud model services or enable local models on demand (local_only slots and local-only capabilities stay on device).',
        notes: [
          '1 user · 10 daily runs execute on their own Runtime: zero hardcoded endpoints or raw API keys in app code.',
          '100 users · 1,000 daily runs spread across 100 personal Runtimes: prove product fit before building billing.',
          '10,000 users · 100,000 daily runs execute across 10,000 Runtimes: your own servers carry only shared multi-user features.',
          '100,000 users · 1,000,000 daily runs stay distributed per user: AI costs as usage grows remain decoupled from your infrastructure.',
        ],
      },
    },
    readerOrbit: {
      stepTag: '03 · User-Side Network Effect',
      scenarioBadge: 'Collaboration illustration · Steps 02–04 built on public Integration & agent.work contracts',
      title: 'The next app a user installs can make your app better, too',
      lead: 'Still the same lightweight Reader—without bundling a PDF parser, speech engine, or assistant. Each authorized capability a user adds to their personal backend unlocks a new workflow.',
      selectorAriaLabel: 'Step through Reader collaboration stages',
      stagePrefix: 'Step',
      centerNode: {
        label: 'Reader',
        sublabel: 'Same app codebase',
      },
      hubNode: {
        label: 'Personal Runtime',
        sublabel: 'Permissions & routing',
      },
      satellites: [
        {
          id: 'model',
          label: 'User’s model',
          sublabel: 'Cloud or local slot',
          contract: 'runtime.consume',
          tone: 'jade',
          unlockedAt: 0,
        },
        {
          id: 'translator',
          label: 'PDFMathTranslate',
          sublabel: 'Formula-safe PDF translation',
          contract: 'integration.consume',
          tone: 'amber',
          unlockedAt: 1,
        },
        {
          id: 'voice',
          label: 'Voice synthesis',
          sublabel: 'Turns translated text to audio',
          contract: 'audio.synthesize',
          tone: 'sky',
          unlockedAt: 2,
        },
        {
          id: 'companion',
          label: 'AI companion',
          sublabel: 'Confirmed brief · private chat isolated',
          contract: 'agent.work',
          tone: 'violet',
          unlockedAt: 3,
          isPrivateIsolated: true,
        },
      ],
      steps: [
        {
          id: 0,
          step: '01',
          shortLabel: 'User’s model',
          title: 'Start with whichever cloud or local model the user picked',
          detail: 'The Reader declares one text slot and runs chapter summaries and Q&A on the user’s chosen model—zero hardcoded API keys.',
          flowLine: 'Reader → Personal Runtime → User’s chosen model',
          outputLabel: 'Paper result (illustrative)',
          outputPreview: 'Raft Consensus Sec. 5 → 3 concise takeaways rendered straight in the Reader sidebar.',
          contractBadge: 'runtime.consume',
          attachedIds: ['model'],
        },
        {
          id: 1,
          step: '02',
          shortLabel: '+ PDF Translator',
          title: 'User installs PDFMathTranslate; Reader calls formula translation',
          detail: 'Skip rebuilding PDF layout and formula parsing inside your Reader—invoke PDFMathTranslate directly with user permission.',
          flowLine: 'Reader ↔ Personal Runtime → PDFMathTranslate',
          outputLabel: 'Paper result (illustrative)',
          outputPreview: 'Original PDF → Bilingual side-by-side translation with math equations and columns intact.',
          contractBadge: 'integration.consume',
          attachedIds: ['model', 'translator'],
        },
        {
          id: 2,
          step: '03',
          shortLabel: '+ Voice Synthesis',
          title: 'Add speech synthesis to turn foreign papers into audio',
          detail: 'Translated passages flow into an audio.synthesize slot so your Reader gains a listen-to-papers flow without shipping speech engines.',
          flowLine: 'Foreign paper → PDF translation → Spoken audio',
          outputLabel: 'Paper result (illustrative)',
          outputPreview: 'Key translated sections → 04:18 spoken study track via audio.synthesize ready to play.',
          contractBadge: 'Integration + audio.synthesize',
          note: 'Illustration: shows a multi-step collaboration pattern built on public Integration and capability contracts, orchestrated by the app on demand.',
          isPrivacyNote: false,
          attachedIds: ['model', 'translator', 'voice'],
        },
        {
          id: 3,
          step: '04',
          shortLabel: '+ AI Companion',
          title: 'Invite a familiar AI companion with a confirmed task brief',
          detail: 'After the user confirms a brief, their AI companion coordinates reading, translation, and audio via agent.work—while private chat history stays strictly isolated.',
          flowLine: 'Confirmed brief → AI companion coordinates all three → Task outputs only',
          outputLabel: 'Paper result (illustrative)',
          outputPreview: '3 queued papers → Summarized, translated, and packaged with audio back onto the Reader shelf.',
          contractBadge: 'agent.work',
          note: 'Privacy boundary: your app receives only task outputs and never gains access to private chat history or Cognition memory.',
          isPrivacyNote: true,
          attachedIds: ['model', 'translator', 'voice', 'companion'],
        },
      ],
    },
    callout: {
      eyebrow: 'Three practical realities',
      title: 'No expensive GPU required. No stack rewrite required.',
      pillars: [
        {
          id: 'no-gpu',
          number: '01',
          title: 'Start cloud-only—no local GPU needed',
          body: 'Users can run on their own cloud model services right away and enable local models whenever needed (local_only slots and local-only capabilities stay on device).',
        },
        {
          id: 'guest-first',
          number: '02',
          title: 'Optional guest-first Web, sign in on demand',
          body: 'Desktop PC Runtime stays signed in; {slug}.nimi.xyz Hosted Web defaults to auth-required, and opting into guest-preview lets visitors browse before signing in.',
        },
        {
          id: 'keep-backend',
          number: '03',
          title: 'Keep your existing backend intact',
          body: 'Your domain, user accounts, collaborative database, and billing stay on your own servers—offload only personal AI compute and private files.',
        },
      ],
    },
    splitZ: {
      eyebrow: 'Lightweight integration',
      title: 'Skip API key settings screens and provider SDK sprawl',
      caption: 'Graceful when visitors are signed out—opens Nimi Center on demand, then calls the user’s chosen model by slot once connected.',
      ribbonText: 'PUBLIC FRONTEND  ·  PERSONAL BACKEND  ·  OPEN INTEROP  ·  ZERO API KEYS  ·  ',
      fileName: 'summarize-notes.ts',
      badge: 'Real input · Guest-safe · Zero keys',
      copyButton: 'Copy code',
      copiedButton: 'Copied',
      copyFailedButton: 'Copy failed',
    },
    proof: {
      eyebrow: 'Real source code & boundaries',
      title: 'Not a concept prototype—inspect real source code',
      body: 'Four live public repositories running cross-app providers, bidirectional tool calls, and a self-hosted website that keeps its own accounts.',
      sourceActionLabel: 'Inspect on GitHub',
      keepTitle: 'What stays yours',
      keepItems: [
        'Your own GitHub repository, UI framework, and visual craft',
        'Your domain data formats, non-AI servers, and existing accounts or billing',
        'Your original open-source license and custom HTTPS domain',
      ],
      limitsTitle: 'Current boundaries',
      limitsItems: [
        'Remote Web / Android calls require the primary PC online with direct P2P connectivity (no cloud relay yet)',
        'Desktop PC Runtime stays signed in; {slug}.nimi.xyz Hosted Web defaults to auth-required (guest-preview is opt-in)',
        'Apps listed in the public directory require an open-source repository and immutable GitHub Releases',
      ],
      platformLinkLabel: 'Explore Nimi Platform capabilities & privacy',
      cases: [
        {
          id: 'readest',
          icon: 'book',
          name: 'Readest',
          badge: 'Local library provider',
          accent: 'jade',
          tilt: -1.4,
          summary: 'Keeps its standalone reader UX while exposing the user’s local library to authorized web clients via integration.provide.',
          links: [
            {
              label: 'library-provider.ts',
              href: 'https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts',
            },
            {
              label: 'library-integration.ts',
              href: 'https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts',
            },
          ],
        },
        {
          id: 'pdfmathtranslate',
          icon: 'languages',
          name: 'PDFMathTranslate',
          badge: 'PDF translation provider',
          accent: 'amber',
          tilt: 1.5,
          summary: 'Packages formula-preserving bilingual PDF translation as an authorized operation peer Nimi Apps can invoke directly.',
          links: [
            {
              label: 'document-provider.ts',
              href: 'https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts',
            },
          ],
        },
        {
          id: 'harness',
          icon: 'terminal',
          name: 'Nimi Harness',
          badge: 'Consumes & provides',
          accent: 'sky',
          tilt: -1.2,
          summary: 'Both discovers and calls granted tools from peer apps and exposes its own task sessions to authorized clients.',
          links: [
            {
              label: 'integration-tools.ts',
              href: 'https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts',
            },
            {
              label: 'session-provider.ts',
              href: 'https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts',
            },
          ],
        },
        {
          id: 'remote-runtime-web',
          icon: 'globe',
          name: 'remote-runtime-web',
          badge: 'Self-hosted hybrid site',
          accent: 'violet',
          tilt: 1.3,
          summary: 'Reference site: keeps its own website accounts and SQLite backend while the browser connects directly to the visitor’s PC over WebRTC.',
          links: [
            {
              label: 'examples/remote-runtime-web',
              href: 'https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web',
            },
          ],
        },
      ],
    },
    marquee: {
      label: 'Real apps & open-source packages in the Nimi ecosystem',
      topApps: [
        { name: 'Readest', tag: 'Reader' },
        { name: 'PDFMathTranslate', tag: 'PDF Translation' },
        { name: 'Nimi Harness', tag: 'PC Workspace' },
        { name: 'Open Notebook', tag: 'Research Notes' },
        { name: 'NoteGen', tag: 'Writing' },
        { name: 'VideoLingo', tag: 'Video Dubbing' },
        { name: 'OpenMontage', tag: 'Video Editor' },
        { name: 'Overtone', tag: 'Audio Studio' },
        { name: 'Vane', tag: 'Search' },
        { name: 'Zhiyu', tag: 'Conversations' },
        { name: 'Nimi Avatar', tag: 'Desktop Embodiment' },
        { name: 'remote-runtime-web', tag: 'Self-Hosted Ref' },
      ],
    },
    launchpad: {
      eyebrow: 'Develop with AI',
      title: 'Choose a task and copy the prompt for your coding agent',
      body: '@nimiplatform/app-tools ships a version-matched nimi-app-lifecycle Skill and static checks (nimi-app check). Paste any prompt below into Claude Code, Codex, Cursor, or Antigravity to audit, adapt, or scaffold.',
      tabsAriaLabel: 'Switch AI launch workflow',
      codeFlavorAriaLabel: 'Switch code example flavor',
      tabs: {
        audit: 'Read-only audit',
        adapt: 'Adapt project',
        create: 'Create new app',
        code: 'Code examples',
      },
      badges: {
        audit: 'Zero edits · No Nimi Home needed',
        adapt: 'Keeps existing UI, data & license',
        create: 'Reads official Skill first',
        code: 'Real notes input · Guest-safe',
      },
      hints: {
        audit: 'Safe to run in any existing project or open-source repo: edits zero files, installs nothing, and maps what stays intact plus the smallest first slice.',
        adapt: 'Paste at the repository root: keeps existing features, UI, data, accounts, and license while routing AI through Nimi’s public capabilities.',
        create: 'Open an empty folder and paste: your agent reads /agent, picks the simplest carrier and slots, and verifies the core workflow.',
        code: 'Declare and configure a text.generate slot named main. If shell.scope is null, use Nimi Center to sign in or connect to the PC.',
      },
      codeFlavors: {
        sdk: 'SDK',
        vercel: 'Vercel AI',
      },
      copyButton: 'Copy',
      copiedButton: 'Copied',
      copyFailedButton: 'Copy failed',
      copyError: 'Clipboard access is unavailable here—please select the text above and copy manually.',
      guides: {
        aiGuide: 'Open full AI Dev Guide',
        agent: 'Agent Bootstrap (/agent)',
        manual: 'Manual quickstart',
        catalog: 'Explore app catalog',
        github: 'GitHub source',
        discord: 'Discord community',
      },
      toolchainLabel: 'Open-source toolchain & protocol sources',
      closingWordmark: 'Build on Personal Backends.',
      closingCaption: 'Nimi · Open-source personal backend & app ecosystem',
    },
  },
};
