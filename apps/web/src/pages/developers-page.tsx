import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Check,
  Clipboard,
  Code2,
  FileCode2,
  GitFork,
  Package,
  PanelsTopLeft,
  Sparkles,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { StoryBuilder } from '../landing/components/story/story-builder.js';
import { useCopyCommand } from '../landing/components/use-copy-command.js';
import { getStoryCopy, type StoryText } from '../landing/content/story-copy.js';
import { CREATE_APP_COMMAND } from '../landing/content/story-model.js';
import type { LandingLocale } from '../landing/i18n/locale.js';
import {
  PublicSiteShell,
  usePublicDocumentMetadata,
  useResolvedPublicLinks,
} from './public-site-shell.js';
import { usePublicPageLocale } from './use-page-locale.js';

const TOOLCHAIN_PACKAGES = [
  {
    id: 'tools',
    Icon: Package,
    license: 'Apache-2.0',
    command: CREATE_APP_COMMAND,
    href: 'https://github.com/nimiplatform/nimi/tree/main/app-tools',
  },
  {
    id: 'shell',
    Icon: Blocks,
    license: 'MIT',
    command: 'pnpm add @nimiplatform/app-shell @nimiplatform/sdk',
    href: 'https://github.com/nimiplatform/nimi/tree/main/packages/app-shell',
  },
  {
    id: 'sdk',
    Icon: Code2,
    license: 'Apache-2.0',
    command: 'pnpm add @nimiplatform/sdk',
    href: 'https://github.com/nimiplatform/nimi/tree/main/sdks/typescript',
  },
  {
    id: 'vercel',
    Icon: Sparkles,
    license: 'Apache-2.0',
    command: 'pnpm add @nimiplatform/sdk-adapter-vercel-ai @nimiplatform/sdk "ai@^7" "@ai-sdk/provider@^4"',
    href: 'https://github.com/nimiplatform/nimi/tree/main/sdks/typescript/adapters/vercel-ai',
  },
  {
    id: 'kit',
    Icon: PanelsTopLeft,
    license: 'MIT',
    command: 'pnpm add @nimiplatform/kit @nimiplatform/sdk',
    href: 'https://github.com/nimiplatform/nimi/tree/main/kit',
  },
] as const;

const TOOLCHAIN_REFERENCES = [
  { id: 'bindings', Icon: FileCode2, href: 'https://github.com/nimiplatform/nimi/tree/main/sdks' },
  { id: 'spec', Icon: Blocks, href: 'https://github.com/nimiplatform/nimi/tree/main/.nimi/spec' },
] as const;

const TRACK_ICONS: Record<'compute' | 'agent', ReadonlyArray<string>> = {
  compute: [
    '/demo/vane-icon.png',
    '/demo/openmontage-icon.png',
    '/demo/drawio-icon.png',
    '/demo/videolingo-icon.png',
  ],
  agent: [
    '/demo/zhiyu-icon.png',
    '/demo/parentos-icon.png',
    '/demo/storybook-icon.png',
    '/demo/odd-bureau-icon.png',
  ],
};

type ToolchainPackage = typeof TOOLCHAIN_PACKAGES[number];
type ToolchainPackageCopy = { title: string; description: string };

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-supported-completeness
const DEVELOPERS_COPY: Readonly<Record<LandingLocale, {
  metaTitle: string;
  metaDescription: string;
  eyebrow: string;
  title: string;
  lead: string;
  guideCta: string;
  adaptationsCta: string;
  repoCta: string;
  highlights: ReadonlyArray<string>;
  tracksEyebrow: string;
  tracksTitle: string;
  tracksBody: string;
  tracks: ReadonlyArray<{
    id: 'compute' | 'agent';
    badge: string;
    title: string;
    summary: string;
    specs: ReadonlyArray<{
      label: string;
      code?: string;
      value: string;
    }>;
    examples: string;
  }>;
  lifecycleTitle: string;
  lifecycleSteps: ReadonlyArray<{
    step: string;
    title: string;
    body: string;
  }>;
  stackTitle: string;
  stackBody: string;
  sourceAction: string;
  copyAction: string;
  copyError: string;
  packages: Record<ToolchainPackage['id'], ToolchainPackageCopy>;
  references: Record<typeof TOOLCHAIN_REFERENCES[number]['id'], {
    label: string;
    description: string;
  }>;
  adaptationBannerTitle: string;
  adaptationBannerBody: string;
  adaptationBannerAction: string;
}>> = {
  zh: {
    metaTitle: '用 Nimi 开发和发布 AI 应用 | Nimi',
    metaDescription: '带上你的项目，接入用户自选的模型，从 GitHub 发布桌面或网页应用。',
    eyebrow: '开发者中心',
    title: '从你的项目出发，接入用户自己的 AI',
    lead: '保留界面、账号和业务逻辑。让用户选择模型，在你的 GitHub 仓库里打包桌面应用或发布网页版。',
    guideCta: '创建第一个应用',
    adaptationsCta: '浏览已发布的应用',
    repoCta: 'GitHub 仓库',
    highlights: [
      '复用本地模型或云服务',
      '沿用 Vercel AI SDK 7',
      '按需接入 React 19 组件',
    ],
    tracksEyebrow: '从一项功能开始',
    tracksTitle: '调用模型，或请伙伴参与工作',
    tracksBody: '先看用户要完成什么。两种方式可以并用，应用也可以把选定的操作开放给其他已授权的应用。',
    tracks: [
      {
        id: 'compute',
        badge: '模型调用',
        title: '给现有工具加上 AI',
        summary: '让字幕编辑器把录音转成带时间信息的文本。用户选择语音模型，编辑器负责分段、校对和导出。',
        specs: [
          {
            label: '接入方式',
            code: 'sdk-adapter-vercel-ai',
            value: '复用 streamText 与工具调用',
          },
          {
            label: '核心能力',
            value: '文本、图像、音视频和音乐，取决于选择的模型',
          },
          {
            label: '数据与状态',
            value: '保留自己的界面、项目格式和存储方式',
          },
        ],
        examples: '已适配：Vane · OpenMontage · Next AI Draw.io · VideoLingo · SillyTavern',
      },
      {
        id: 'agent',
        badge: '伙伴与世界',
        title: '请伙伴参与一项具体工作',
        summary: '在故事应用里延续一段对话，或只提供本次工作的材料和工具。参与工作不会自动取得私聊历史。',
        specs: [
          {
            label: '接入方式',
            code: '@nimiplatform/kit',
            value: '嵌入记忆面板与桌面桥接组件',
          },
          {
            label: '核心能力',
            value: '延续伙伴主对话，或仅协办当前任务（不碰私聊）',
          },
          {
            label: '数据与状态',
            value: '由应用保存进度和结果',
          },
        ],
        examples: '原生代表：织羽 · ParentOS · Storybook · 奇物局 · World Studio',
      },
    ],
    lifecycleTitle: '从仓库到公开目录',
    lifecycleSteps: [
      {
        step: '01 · 准备项目',
        title: '创建应用或接入已有仓库',
        body: '用 nimi-app create 新建项目，或按接入指南预览 init --adopt 会修改的文件。',
      },
      {
        step: '02 · 写清清单',
        title: '准备 nimi.app.yaml 与 NIMI_APP.md',
        body: '声明模型需求和权限，告诉用户数据会去哪里。',
      },
      {
        step: '03 · 实时联调',
        title: '在桌面上跑通一项功能',
        body: 'v2 应用需要 Home 0.3.0-rc.1 或更高版本；下一个安装包发布前，可先从源码运行 pnpm dev:desktop。登录、准备模型并开启开发者模式后再试。',
      },
      {
        step: '04 · 发布',
        title: '从自己的 GitHub 仓库发行',
        body: '把不可变发行包提交至 Registry。审核通过并启用商店资料后，用户才能在目录中找到它。',
      },
    ],
    stackTitle: '选择项目需要的工具',
    stackBody: '新项目从 App Tools 开始。已有项目按功能添加 App Shell、SDK、适配器或界面组件。',
    sourceAction: '源码',
    copyAction: '复制命令',
    copyError: '复制失败。请选择命令后手动复制。',
    packages: {
      tools: {
        title: 'App Tools',
        description: '创建应用、校验清单、本地调试，并打包桌面或网页版本。',
      },
      shell: {
        title: 'App Shell',
        description: '接入 Nimi Center、模型选择器、登录状态和会话作用域，无需重写界面。',
      },
      sdk: {
        title: 'TypeScript SDK',
        description: '调用用户选择的模型，发现已授权的服务，或请伙伴参与工作。',
      },
      vercel: {
        title: 'Vercel AI SDK 适配器',
        description: '把 Nimi 接入 AI SDK 7，保留原有的流式输出与工具调用逻辑。',
      },
      kit: {
        title: 'Kit',
        description: '复用 React 19 界面组件、原生桌面宿主与记忆视图。',
      },
    },
    references: {
      bindings: {
        label: '浏览 TypeScript SDK 与生成契约',
        description: '查看 @nimiplatform/sdk 的实现、契约生成器和一致性测试。',
      },
      spec: {
        label: '查阅平台协议规范',
        description: '深入了解能力路由、应用准入与隐私边界定义。',
      },
    },
    adaptationBannerTitle: '看看其他作者做了什么',
    adaptationBannerBody: '到应用目录查看已经发布的项目，了解每款应用支持哪些平台、需要哪些权限。',
    adaptationBannerAction: '查看应用目录',
  },
  en: {
    metaTitle: 'Build and publish AI apps | Nimi',
    metaDescription: 'Bring your own project, use the models people choose and ship a desktop or web app from GitHub.',
    eyebrow: 'For developers',
    title: 'Build on the AI people already use',
    lead: 'Keep your interface, accounts and workflow. Let people choose a model and publish desktop or web releases from your own GitHub repository.',
    guideCta: 'Create your first app',
    adaptationsCta: 'Browse published apps',
    repoCta: 'GitHub Repository',
    highlights: [
      'Reuse local or cloud models',
      'Keep your Vercel AI SDK 7 tools',
      'Add React 19 components as needed',
    ],
    tracksEyebrow: 'Start with one feature',
    tracksTitle: 'Use a model or invite a companion',
    tracksBody: 'Choose what fits the task. You can combine both approaches and offer selected operations to other apps with the user’s permission.',
    tracks: [
      {
        id: 'compute',
        badge: 'Model access',
        title: 'Add AI to an existing tool',
        summary: 'A subtitle editor can send audio to a model the user chooses, then handle timing, edits and export in its own timeline.',
        specs: [
          {
            label: 'Integration',
            code: 'sdk-adapter-vercel-ai',
            value: 'keeps streamText & tool loops',
          },
          {
            label: 'Capabilities',
            value: 'Text, images, audio, video and music, depending on the selected model',
          },
          {
            label: 'Data & State',
            value: 'Keep your own UI, project format and storage',
          },
        ],
        examples: 'Adapted examples: Vane · OpenMontage · Next AI Draw.io · VideoLingo · SillyTavern',
      },
      {
        id: 'agent',
        badge: 'Companions and worlds',
        title: 'Invite a companion into a task',
        summary: 'Continue a story in chat or supply just the material and tools for one task. Work access alone never grants the chat history.',
        specs: [
          {
            label: 'Integration',
            code: '@nimiplatform/kit',
            value: 'memory drawers & desktop bridges',
          },
          {
            label: 'Capabilities',
            value: 'Continue shared chats, or run tasks without private DMs',
          },
          {
            label: 'Data & State',
            value: 'Your app keeps its progress and results',
          },
        ],
        examples: 'Native examples: Zhiyu · ParentOS · Storybook · Odd Bureau · World Studio',
      },
    ],
    lifecycleTitle: 'From repository to public catalog',
    lifecycleSteps: [
      {
        step: '01 · Project',
        title: 'Start fresh or use your repository',
        body: 'Run nimi-app create for a new project. For an existing app, preview the changes from init --adopt first.',
      },
      {
        step: '02 · Declare',
        title: 'Prepare nimi.app.yaml and NIMI_APP.md',
        body: 'Declare the access and models you need. Explain where user data goes.',
      },
      {
        step: '03 · Test',
        title: 'Run a task on desktop',
        body: 'v2 apps require Home 0.3.0-rc.1 or later; until the next installer ships, run pnpm dev:desktop from source. Sign in, prepare a model and enable Developer Mode.',
      },
      {
        step: '04 · Publish',
        title: 'Release from your GitHub repository',
        body: 'Submit an immutable release for Registry review. Discovery requires approval and an active storefront listing.',
      },
    ],
    stackTitle: 'Choose your tools',
    stackBody: 'Start a new project with App Tools. Add App Shell, the SDK, an adapter or UI components to suit your workflow.',
    sourceAction: 'Source',
    copyAction: 'Copy command',
    copyError: 'Couldn’t copy the command. Select it and copy it manually.',
    packages: {
      tools: {
        title: 'App Tools',
        description: 'Scaffold apps, validate manifests, debug locally and package desktop or web releases.',
      },
      shell: {
        title: 'App Shell',
        description: 'Add Nimi Center, model pickers, sign-in controls and session scope without rebuilding your UI.',
      },
      sdk: {
        title: 'TypeScript SDK',
        description: 'Use the selected model, discover authorized services and invite a companion to work.',
      },
      vercel: {
        title: 'Vercel AI SDK Adapter',
        description: 'Plug Nimi into AI SDK 7 while keeping your streaming and tool loops.',
      },
      kit: {
        title: 'Kit',
        description: 'Reusable React 19 UI components, native desktop hosts and memory views.',
      },
    },
    references: {
      bindings: {
        label: 'Browse TypeScript SDK & Generators',
        description: 'Inspect the SDK implementation, contract generators and conformance tests in sdks/.',
      },
      spec: {
        label: 'Read the platform specification',
        description: 'Detailed protocol, routing, admission, and privacy rules.',
      },
    },
    adaptationBannerTitle: 'See what other authors build',
    adaptationBannerBody: 'Check the catalog for published apps, available platforms and requested permissions.',
    adaptationBannerAction: 'Explore the app catalog',
  },
};

function ToolchainCard({ pkg, copy, t }: {
  pkg: ToolchainPackage;
  copy: typeof DEVELOPERS_COPY[LandingLocale];
  t: StoryText;
}) {
  const { Icon, href, command, license } = pkg;
  const { title, description } = copy.packages[pkg.id];
  const { copy: copyCommand, copyStatus } = useCopyCommand(command);
  const copyLabel = `${copy.copyAction} · ${title}`;

  return (
    <article className="public-domain-card">
      <span className="story-pillar-icon" aria-hidden="true"><Icon size={20} /></span>
      <h3>{title}</h3>
      <p className="public-domain-summary">{description}</p>
      <div className="public-pkg-footer">
        <small>{license}</small>
        <a href={href} target="_blank" rel="noreferrer" className="public-external-link" aria-label={`${copy.sourceAction} · ${title}`}>
          {copy.sourceAction}
          <ArrowUpRight size={14} aria-hidden="true" />
        </a>
      </div>
      <div className="public-toolchain-command">
        <pre tabIndex={0}><code>{command}</code></pre>
        <button
          type="button"
          onClick={copyCommand}
          aria-label={copyLabel}
          title={copyStatus === 'copied' ? t('builder.copiedCommand') : copyLabel}
        >
          {copyStatus === 'copied' ? <Check size={17} aria-hidden="true" /> : <Clipboard size={17} aria-hidden="true" />}
        </button>
      </div>
      <span role="status" className={copyStatus === 'error' ? 'public-command-copy-error' : 'sr-only'}>
        {copyStatus === 'copied' ? t('builder.copiedCommand') : copyStatus === 'error' ? copy.copyError : ''}
      </span>
    </article>
  );
}

export function DevelopersPage() {
  const [locale, setLocale] = usePublicPageLocale();
  const copy = DEVELOPERS_COPY[locale];
  const storyCopy = getStoryCopy(locale);
  const t: StoryText = (key) => storyCopy[key];
  const links = useResolvedPublicLinks(locale);

  usePublicDocumentMetadata(copy.metaTitle, copy.metaDescription, '/developers', locale);

  return (
    <PublicSiteShell locale={locale} onLocaleChange={setLocale} activePath="/developers">
      <section className="public-hero-section">
        <div className="story-container">
          <div className="public-hero-header">
            <span className="public-eyebrow">{copy.eyebrow}</span>
            <h1>{copy.title}</h1>
            <p className="public-hero-lead">{copy.lead}</p>
            <div className="public-hero-actions">
              <a href={links.createGuideUrl} className="story-button">
                <span>{copy.guideCta}</span>
              </a>
              <Link to={withLocaleQuery('/apps', locale)} className="story-button story-button-outline">
                <span>{copy.adaptationsCta}</span>
              </Link>
              <a href={links.githubUrl} className="story-link">
                <span>{copy.repoCta}</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
          </div>

          <div className="public-home-highlights-strip public-dev-highlights-strip">
            {copy.highlights.map((label) => (
              <div key={label} className="public-home-highlight-pill">
                <Check size={15} aria-hidden="true" />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="tracks" className="public-page-section public-section-tinted" aria-labelledby="tracks-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.tracksEyebrow}</span>
            <h2 id="tracks-heading">{copy.tracksTitle}</h2>
            <p>{copy.tracksBody}</p>
          </header>

          <div className="public-two-column-cards public-tracks-grid">
            {copy.tracks.map((track) => (
              <article key={track.id} className="public-info-card public-track-card" data-track={track.id}>
                <div className="public-domain-card-top">
                  <div className="public-track-icons" aria-hidden="true">
                    {TRACK_ICONS[track.id].map((src) => (
                      <img key={src} src={src} alt="" width={28} height={28} loading="lazy" decoding="async" />
                    ))}
                  </div>
                  <span className="public-domain-badge">{track.badge}</span>
                </div>
                <h3>{track.title}</h3>
                <p>{track.summary}</p>
                <dl className="public-track-specs">
                  {track.specs.map((spec) => (
                    <div key={spec.label} className="public-track-spec-row">
                      <dt>{spec.label}</dt>
                      <dd>
                        {spec.code ? <code className="public-track-spec-code">{spec.code}</code> : null}
                        <span>{spec.value}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
                <small className="public-track-examples">{track.examples}</small>
              </article>
            ))}
          </div>

          <div className="public-lifecycle-wrap">
            <h3 className="public-lifecycle-heading">{copy.lifecycleTitle}</h3>
            <div className="public-lifecycle-grid">
              {copy.lifecycleSteps.map((item) => (
                <article key={item.step} className="public-routing-card public-lifecycle-card">
                  <span>{item.step}</span>
                  <h4>{item.title}</h4>
                  <p>{item.body}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      <StoryBuilder t={t} links={links} />

      <section id="surfaces" className="public-page-section public-section-tinted" aria-labelledby="surfaces-heading">
        <div className="story-container">
          <header className="story-heading">
            <h2 id="surfaces-heading">{copy.stackTitle}</h2>
            <p>{copy.stackBody}</p>
          </header>

          <div className="public-toolchain-grid">
            {TOOLCHAIN_PACKAGES.map((pkg) => <ToolchainCard key={pkg.id} pkg={pkg} copy={copy} t={t} />)}
          </div>

          <div className="public-toolchain-references">
            {TOOLCHAIN_REFERENCES.map(({ id, Icon, href }) => {
              const { label, description } = copy.references[id];
              return (
                <a key={id} href={href} target="_blank" rel="noreferrer" className="public-toolchain-reference">
                  <Icon size={19} aria-hidden="true" />
                  <span>
                    <strong>{label}</strong>
                    <small>{description}</small>
                  </span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              );
            })}
          </div>

          <aside className="public-info-card public-adaptation-cta">
            <div>
              <h3>{copy.adaptationBannerTitle}</h3>
              <p>{copy.adaptationBannerBody}</p>
            </div>
            <Link to={withLocaleQuery('/apps#apps-catalog', locale)} className="story-button">
              <span>{copy.adaptationBannerAction}</span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </aside>

          <div className="public-two-column-cards public-community-grid">
            <a
              href={links.githubUrl}
              target="_blank"
              rel="noreferrer"
              className="public-info-card public-community-card"
            >
              <div className="public-domain-card-top">
                <span className="story-pillar-icon" aria-hidden="true">
                  <GitFork size={20} />
                </span>
                <span className="public-domain-badge">Apache-2.0 / MIT</span>
              </div>
              <h3>{locale === 'zh' ? 'Nimi 开源仓库' : 'Nimi open-source repository'}</h3>
              <p>
                {locale === 'zh'
                  ? '查看 Runtime、Cognition、Desktop、App Shell、SDK、Kit 与 App Tools 的源代码，提交问题或参与贡献。'
                  : 'Browse source code for Runtime, Cognition, Desktop, App Shell, SDK, Kit and App Tools, open issues or contribute.'}
              </p>
              <span className="story-portal-action">
                <span>github.com/nimiplatform/nimi</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </span>
            </a>

            <a
              href={links.discordUrl}
              target="_blank"
              rel="noreferrer"
              className="public-info-card public-community-card"
            >
              <div className="public-domain-card-top">
                <span className="story-pillar-icon" aria-hidden="true">
                  <Sparkles size={20} />
                </span>
                <span className="public-domain-badge">Discord</span>
              </div>
              <h3>{locale === 'zh' ? '加入社区讨论' : 'Join the community'}</h3>
              <p>
                {locale === 'zh'
                  ? '和团队及其他开发者交流本地模型配置、开源项目适配与版本更新。'
                  : 'Talk with the team and other developers about local model setups, open-source adaptations and releases.'}
              </p>
              <span className="story-portal-action">
                <span>{locale === 'zh' ? '前往 Discord' : 'Open Discord'}</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </span>
            </a>
          </div>
        </div>
      </section>
    </PublicSiteShell>
  );
}
