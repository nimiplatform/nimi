import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import type { LandingLocale } from '../landing/i18n/locale.js';
import { getEcosystemAppCounts } from './app-ecosystem-data.js';
import { CAPABILITY_LABELS } from './informational-content.js';
import { PlatformCapabilityPreview, SAMPLE_ICONS } from './platform-capability-preview.js';
import { PlatformCapabilityRouteCounts } from './platform-capability-routes.js';
import {
  CAPABILITY_SAMPLES,
  PLATFORM_CAPABILITIES,
  type CapabilityGroup,
  type CapabilityId,
} from './platform-capability-samples.js';
import { PlatformIntegrationsSection } from './platform-integrations-section.js';
import {
  PlatformContinuumSection,
  PlatformSovereignConsole,
  type DomainId,
  type StageId,
} from './platform-interactive-sections.js';
import { PlatformMemoryIdentitySection } from './platform-memory-identity-section.js';
import { PlatformStackStage } from './platform-stack-stage.js';
import {
  PublicSiteShell,
  usePublicDocumentMetadata,
  useResolvedPublicLinks,
} from './public-site-shell.js';
import { usePublicPageLocale } from './use-page-locale.js';

const PLATFORM_APP_COUNTS = getEcosystemAppCounts('en');

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-positioning
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-owner-boundary
// @nimi-authority: rule.nimi.runtime.integration.custody
const CAPABILITY_GROUPS = ['text', 'visual', 'audio', 'realtime'] as const;
const ACTIVE_CAPABILITIES = CAPABILITY_GROUPS.flatMap((group) => (
  PLATFORM_CAPABILITIES[group].map((id) => ({ id, group }))
));

const PLATFORM_CAPABILITY_LABELS: typeof CAPABILITY_LABELS = {
  ...CAPABILITY_LABELS,
  en: {
    ...CAPABILITY_LABELS.en,
    'text.generate': 'Text & multimodal',
    'image.generate': 'Image generation',
    'video.generate': 'Video generation',
    'music.generate': 'Music generation',
    'realtime.interact': 'Realtime duplex',
  },
};

const PLATFORM_COPY: Readonly<Record<LandingLocale, {
  metaTitle: string;
  metaDescription: string;
  eyebrow: string;
  title: string;
  lead: string;
  downloadCta: string;
  roadmapCta: string;
  sourceCta: string;
  specCta: string;
  blueprintSwitchLabel: string;
  blueprintModeNimi: string;
  blueprintModeLegacy: string;
  blueprintTopTierLabel: string;
  blueprintTopTierNote: string;
  blueprintSurfaces: ReadonlyArray<{ name: string; tag: string; isFuture?: boolean }>;
  blueprintCoreLabel: string;
  blueprintCoreTitle: string;
  blueprintCorePillars: ReadonlyArray<{ name: string; role: string }>;
  blueprintBottomTierLabel: string;
  blueprintBottomTierNote: string;
  blueprintSubstrates: ReadonlyArray<string>;
  legacyCaption: string;
  legacySilos: ReadonlyArray<{ app: string; issue1: string; issue2: string }>;
  legacySummary: string;
  matrixEyebrow: string;
  matrixTitle: string;
  matrixLead: string;
  textSubFeaturesLabel: string;
  textSubFeatures: ReadonlyArray<string>;
  routingPrinciples: ReadonlyArray<string>;
  groups: Record<CapabilityGroup, { title: string; countBadge: string }>;
  capabilityGroupsLabel: string;
  capabilityFiltersLabel: string;
  capabilitySampleSourceLab: string;
  capabilitySampleSourceRuntime: string;
  planeBothBadge: string;
  planeLocalOnlyBadge: string;
  planeCloudLiveBadge: string;
  costBoundaryTitle: string;
  costBoundaryBody: string;
  integrationsEyebrow: string;
  integrationsTitle: string;
  integrationsLead: string;
  domainsEyebrow: string;
  domainsTitle: string;
  domainsLead: string;
  domainsOwnsLabel: string;
  domainsBoundaryLabel: string;
  domains: ReadonlyArray<{
    id: DomainId;
    badge: string;
    title: string;
    summary: string;
    owns: string;
    boundary: string;
  }>;
  openSourceBoundary: string;
  topologyEyebrow: string;
  topologyTitle: string;
  topologyLead: string;
  topologyStages: ReadonlyArray<{
    id: StageId;
    step: string;
    status: string;
    title: string;
    body: string;
    milestones: ReadonlyArray<string>;
  }>;
  trustEyebrow: string;
  trustTitle: string;
  trustLead: string;
  dataRoot: { title: string; body: string };
  permissions: { title: string; body: string };
  resilience: { title: string; body: string; link: string };
  signing: { title: string; body: string; link: string };
}>> = {
  zh: {
    metaTitle: '应用如何共享 AI 和彼此协作 | Nimi',
    metaDescription: '在自己的电脑上管理模型、伙伴记忆和应用连接。了解请求在哪里运行，哪些内容可以共享，以及怎样收回访问权限。',
    eyebrow: 'Nimi 平台',
    title: '让独立应用共享模型、按授权协作',
    lead: '阅读器知道你读到哪一页，翻译工具擅长保留论文的排版。要让两者配合，应用可以开放具体操作，由你决定谁能调用。模型可以复用，私有文件仍由各应用分别管理。',
    downloadCta: '下载桌面版 Beta',
    roadmapCta: '查看可用范围与未来方向',
    sourceCta: 'GitHub 开源仓库',
    specCta: '架构协议规范',
    blueprintSwitchLabel: '比较两种配置方式',
    blueprintModeNimi: '在 Nimi 里复用',
    blueprintModeLegacy: '各应用单独配置',
    blueprintTopTierLabel: '应用与设备',
    blueprintTopTierNote: '不同应用可以选择同一个模型，保留各自的工作流程。',
    blueprintSurfaces: [
      { name: 'Nimi Home', tag: '已落地' },
      { name: `${PLATFORM_APP_COUNTS.total} 款精选应用`, tag: '示例' },
      { name: '有声常驻伙伴', tag: '已落地' },
      { name: '网页与 Android', tag: '需授权' },
      { name: '家居与嵌入式设备', tag: '探索中', isFuture: true },
    ],
    blueprintCoreLabel: '在电脑上管理你的 AI',
    blueprintCoreTitle: 'Runtime 负责执行，Cognition 保存伙伴记忆，Realm 提供账号与连接协调。',
    blueprintCorePillars: [
      { name: 'Runtime · 执行与连接', role: '按应用需求调用模型和已授权服务' },
      { name: 'Cognition · 本机记忆', role: '按伙伴分别保存可查看、可更正的记忆' },
      { name: 'Realm · 账号与世界', role: '管理账号、角色和共享世界，协调主电脑绑定' },
    ],
    blueprintBottomTierLabel: '模型、服务与存储',
    blueprintBottomTierNote: '为不同任务选用合适的模型。切换服务时，伙伴记忆仍保存在电脑上。',
    blueprintSubstrates: [
      '本机 Apple Silicon / GPU 推理引擎',
      '你自选的云端多模态服务',
      '本地私有目录存储',
    ],
    legacyCaption: '分别设置时，同一台电脑上的应用可能需要重复准备模型。',
    legacySilos: [
      { app: '研究工具', issue1: '单独运行模型', issue2: '资料留在当前工具' },
      { app: '视频编辑器', issue1: '另配转写服务', issue2: '重新选择语音模型' },
      { app: '笔记工具', issue1: '单独配置向量模型', issue2: '重新导入偏好' },
      { app: '网页对话', issue1: '单独填写密钥', issue2: '记录留在网页端' },
    ],
    legacySummary: '每接入一款工具，你可能需要再下载一次模型、填写一次密钥，或重新说明同一件事。',
    matrixEyebrow: '01 · 模型与任务',
    matrixTitle: '从文字、图像到音视频，看看不同模型能做什么',
    matrixLead: '浏览 20 项能力示例，覆盖语音转写、图像生成与视频处理等任务。实际可用能力取决于应用、模型及你的配置。',
    textSubFeaturesLabel: '内置多模态输入 · 推理链 · JSON · 64 路工具',
    textSubFeatures: [],
    routingPrinciples: [],
    groups: {
      text: { title: '思考与判断', countBadge: '4' },
      visual: { title: '视觉与超清', countBadge: '7' },
      audio: { title: '语音与音乐', countBadge: '8' },
      realtime: { title: '实时通话', countBadge: '1' },
    },
    capabilityGroupsLabel: '20 项 AI 能力示例',
    capabilityFiltersLabel: '选择一项能力查看示例',
    capabilitySampleSourceLab: 'Nimi Lab 实测记录',
    capabilitySampleSourceRuntime: 'Runtime 标准能力契约',
    planeBothBadge: '本机 + 云端',
    planeLocalOnlyBadge: '纯本机',
    planeCloudLiveBadge: '实时流',
    costBoundaryTitle: '模型计费方式',
    costBoundaryBody: '本地推理使用你的硬件，不收云端接口费。选择云服务时，必要的上下文会发给服务商，费用取决于你的套餐和用量。',
    integrationsEyebrow: '02 · 连接与授权',
    integrationsTitle: '选定一项操作，决定谁能用',
    integrationsLead: '在 Home 连接消息服务或 MCP 工具。你可以让应用读取指定来源，也可以单独允许它发送消息。收回一款应用的授权，其他应用仍可使用原有连接。',
    domainsEyebrow: '03 · 伙伴与记忆',
    domainsTitle: '同一位伙伴，按场景决定带进哪些记忆',
    domainsLead: '在不同应用继续对话，也可以只给伙伴一份简报。一次工作无需共享全部私聊。',
    domainsOwnsLabel: '负责什么',
    domainsBoundaryLabel: '访问范围',
    domains: [
      {
        id: 'runtime',
        badge: 'Apache-2.0 开源',
        title: 'Runtime · 执行与连接',
        summary: '在主电脑上接收应用请求，调用选定的模型和已授权服务。',
        owns: '管理本地推理进程、云端凭据和连接权限。',
        boundary: '本地调用失败时不会悄悄切换到云端。使用连接的应用拿不到原始密钥。',
      },
      {
        id: 'cognition',
        badge: '开源 · 本机记忆',
        title: 'Cognition · 连续记忆引擎',
        summary: '每位伙伴的长期记忆单独保存在电脑上。',
        owns: '你可以检查记忆来源、更正内容或选择遗忘。',
        boundary: '选择云端推理时，请求可能包含相关的记忆片段。',
      },
      {
        id: 'realm',
        badge: '互联服务',
        title: 'Realm · 身份与世界网络',
        summary: '管理账号身份、角色和世界，帮助其他设备找到你的主电脑。',
        owns: '统一账号认证、主设备绑定协调、社交可见性控制与公开世界目录。',
        boundary: '连接同一账号不会自动上传本地模型、伙伴对话或文件。',
      },
    ],
    openSourceBoundary: 'Runtime、Cognition、桌面端、SDK、Kit 和 App Tools 已开源。Realm 服务端由 Nimi Network Limited 运营，未开源。',
    topologyEyebrow: '04 · 可用范围与未来方向',
    topologyTitle: '从电脑走向更多设备',
    topologyLead: '桌面版可以直接安装。网页和 Android 应用按来源接入电脑。我们也在探索家中其他设备可以怎样参与。',
    topologyStages: [
      {
        id: 'desktop',
        step: '现在 · 已开放下载',
        status: '公开测试版 Beta',
        title: '在电脑上使用 Nimi',
        body: '下载 Apple Silicon Mac 或 Windows x64 安装包。用浏览器登录后，在 Home 准备模型或接入云服务。',
        milestones: [
          '为各项任务选择可用的本地或云端模型',
          '在 Home 管理应用与外部连接的授权',
          `示例包括 ${PLATFORM_APP_COUNTS.official} 款官方应用和 ${PLATFORM_APP_COUNTS.adapted} 款适配项目`,
        ],
      },
      {
        id: 'remote',
        step: '跨设备使用',
        status: '按应用授权',
        title: '从网页或 Android 应用连接电脑',
        body: '主电脑在线、网络支持直连时，已授权应用可以连接你的主电脑。无法直连时不经中继。',
        milestones: [
          '高权限来源还需在桌面端确认',
          '每款应用按其权限使用模型和数据',
          '独立手机应用尚未上架应用商店',
        ],
      },
      {
        id: 'roadmap',
        step: '未来探索',
        status: '长期架构方向',
        title: '让家里的设备参与日常任务',
        body: '我们在探索家中的常驻设备能否提供计算、感知或交互能力。接入前需要回答几个问题。',
        milestones: [
          '哪些任务需要设备一直在线？',
          '哪些信息可以在设备间传递？',
          '人怎样中止操作或收回访问权？',
        ],
      },
    ],
    trustEyebrow: '05 · 数据与控制',
    trustTitle: '你的数据、权限与校验方式',
    trustLead: '查看存储位置、应用权限、离线使用条件和安装包验证方式。',
    dataRoot: {
      title: '存储目录由你亲手指定',
      body: '首次登录后选择本地数据目录，可以稍后再下载模型。',
    },
    permissions: {
      title: '应用权限先声明、后放行',
      body: '安装时查看应用声明的能力。应用使用集成连接时，还需要对应的操作权限。',
    },
    resilience: {
      title: '断网时的可用范围',
      body: '首次登录需要联网。本机登录仍有效时，可以离线使用已准备好的本地模型。云服务和远程连接仍需网络。',
      link: '前往账号与主机中心',
    },
    signing: {
      title: '开源核心与安装包验证',
      body: '可以核对公开源码、安装包 SHA-256 和签名更新清单。Windows Beta 安装包尚无 Authenticode 签名。',
      link: '代码签名与校验政策',
    },
  },
  en: {
    metaTitle: 'How apps share AI and work together | Nimi',
    metaDescription: 'See where AI requests run, how apps use a shared model and how you control access to services and companion memory.',
    eyebrow: 'Nimi Platform',
    title: 'Independent apps that share models and work together',
    lead: 'A reader knows your place in a book. A translator knows how to preserve a page layout. To work together, apps can offer specific operations and let you choose who may use them. Sharing a model does not give either app access to the other’s private files.',
    downloadCta: 'Download Desktop Beta',
    roadmapCta: 'Today and beyond',
    sourceCta: 'Open Source on GitHub',
    specCta: 'Protocol Specification',
    blueprintSwitchLabel: 'Compare app setups',
    blueprintModeNimi: 'Shared setup in Nimi',
    blueprintModeLegacy: 'Separate app setups',
    blueprintTopTierLabel: 'Apps and devices',
    blueprintTopTierNote: 'Apps can use the same model and keep their own workflows.',
    blueprintSurfaces: [
      { name: 'Nimi Home Hub', tag: 'Live Today' },
      { name: `${PLATFORM_APP_COUNTS.total} Curated Apps`, tag: 'Examples' },
      { name: 'Voiced Companions', tag: 'Live Today' },
      { name: 'Web and Android', tag: 'By permission' },
      { name: 'Home and embedded devices', tag: 'Exploring', isFuture: true },
    ],
    blueprintCoreLabel: 'Manage AI from your PC',
    blueprintCoreTitle: 'Runtime handles requests, Cognition keeps companion memories and Realm connects your account to your PC.',
    blueprintCorePillars: [
      { name: 'Runtime · Execution', role: 'Routes model requests and authorized calls' },
      { name: 'Cognition · Memory', role: 'Keeps memories you can review for each companion' },
      { name: 'Realm · Accounts', role: 'Manages identity, characters and shared worlds' },
    ],
    blueprintBottomTierLabel: 'Models, services and storage',
    blueprintBottomTierNote: 'Choose a compatible model for each task. Companion memory stays on your PC when you switch services.',
    blueprintSubstrates: [
      'Local Apple silicon / GPU engines',
      'User-chosen cloud model connectors',
      'User-selected local storage directory',
    ],
    legacyCaption: 'With separate setups, several apps can end up installing the same model.',
    legacySilos: [
      { app: 'Research', issue1: 'Separate model process', issue2: 'Sources in one app' },
      { app: 'Video editor', issue1: 'Separate transcription setup', issue2: 'Pick a voice model again' },
      { app: 'Notes', issue1: 'Separate embedding model', issue2: 'Import settings again' },
      { app: 'Web chat', issue1: 'Another API key', issue2: 'History in one service' },
    ],
    legacySummary: 'Each new tool can mean another download, another copy of a key or another explanation of the same project.',
    matrixEyebrow: '01 · Models and tasks',
    matrixTitle: 'Explore what different models can do',
    matrixLead: 'Explore 20 examples, from transcribing speech to generating images and processing video. Availability depends on the app, the model and how you configure it.',
    textSubFeaturesLabel: 'Multimodal input · Reasoning · Strict JSON · 64 tools',
    textSubFeatures: [],
    routingPrinciples: [],
    groups: {
      text: { title: 'Think & Decide', countBadge: '4' },
      visual: { title: 'Vision & 4K', countBadge: '7' },
      audio: { title: 'Voice & Music', countBadge: '8' },
      realtime: { title: 'Live Call', countBadge: '1' },
    },
    capabilityGroupsLabel: '20 AI capability examples',
    capabilityFiltersLabel: 'Choose a capability to preview',
    capabilitySampleSourceLab: 'Nimi Lab recorded sample',
    capabilitySampleSourceRuntime: 'Runtime capability contract',
    planeBothBadge: 'Local + Cloud',
    planeLocalOnlyBadge: 'Local only',
    planeCloudLiveBadge: 'Live stream',
    costBoundaryTitle: 'Inference cost',
    costBoundaryBody: 'Local inference uses your hardware. Cloud requests send the necessary context to your provider, which may charge for usage under your plan.',
    integrationsEyebrow: '02 · Connections and permissions',
    integrationsTitle: 'Choose which apps can use a connection',
    integrationsLead: 'Connect a messaging service or an MCP tool in Home. You can grant read access separately from sending messages. Withdraw one app’s access without disconnecting the others.',
    domainsEyebrow: '03 · Companions and memory',
    domainsTitle: 'One companion, scoped memory for every task',
    domainsLead: 'Continue a conversation in another app, or share only a brief for a task. The app can work with a companion without reading your chat history.',
    domainsOwnsLabel: 'What it owns',
    domainsBoundaryLabel: 'Access',
    domains: [
      {
        id: 'runtime',
        badge: 'Apache-2.0',
        title: 'Runtime · Models and connections',
        summary: 'Handles app requests on the primary PC using the selected model and approved connections.',
        owns: 'Manages local inference, provider credentials and permissions.',
        boundary: 'A failed local call stays local. Connected apps never receive the raw provider key.',
      },
      {
        id: 'cognition',
        badge: 'Open Source',
        title: 'Cognition · Local Memory Kernel',
        summary: 'Stores each companion’s long-term memory separately on your PC.',
        owns: 'Review where a memory came from, correct a detail or ask to forget it.',
        boundary: 'When you choose a cloud model, the request may include relevant memory excerpts.',
      },
      {
        id: 'realm',
        badge: 'Managed Service',
        title: 'Realm · Identity & World Network',
        summary: 'Manages accounts, characters and worlds and helps devices find your primary PC.',
        owns: 'Unified authentication, primary host binding, friend visibility, and public world/app catalogs.',
        boundary: 'Connecting your account does not automatically upload local models, companion conversations or files.',
      },
    ],
    openSourceBoundary: 'Runtime, Cognition, Desktop, the SDK, Kit and App Tools are open source. Realm is a private service operated by Nimi Network Limited.',
    topologyEyebrow: '04 · Availability and plans',
    topologyTitle: 'From your PC to other devices',
    topologyLead: 'Start with the desktop app. Approved web and Android clients can connect to it. We’re exploring what other devices around the home could contribute.',
    topologyStages: [
      {
        id: 'desktop',
        step: 'Now · Available Today',
        status: 'Public Beta',
        title: 'Start on your computer',
        body: 'Install Nimi on an Apple silicon Mac or Windows x64 PC. Sign in through your browser and set up a model or service in Home.',
        milestones: [
          'Select a local or cloud model for each task',
          'Manage app permissions and external connections in Home',
          `Examples include ${PLATFORM_APP_COUNTS.official} official apps and ${PLATFORM_APP_COUNTS.adapted} adaptations`,
        ],
      },
      {
        id: 'remote',
        step: 'Across devices',
        status: 'Authorized per app',
        title: 'Connect from the web or Android',
        body: 'An authorized app needs your primary PC online and a network that permits a direct connection. There is no relay fallback.',
        milestones: [
          'Confirm high-privilege sources in Desktop Home',
          'Each app uses only the capabilities it can access',
          'Standalone mobile apps are not yet in app stores',
        ],
      },
      {
        id: 'roadmap',
        step: 'Looking ahead',
        status: 'Long-Term Direction',
        title: 'Involving home devices in everyday tasks',
        body: 'We’re exploring computing, sensing and interaction on home devices. Each new use brings its own questions.',
        milestones: [
          'Which tasks need an always-on device?',
          'What information can travel between devices?',
          'How can someone stop an action or withdraw access?',
        ],
      },
    ],
    trustEyebrow: '05 · Data and control',
    trustTitle: 'Your data, permissions and verification',
    trustLead: 'Check storage, permissions, offline access and how to verify a download.',
    dataRoot: {
      title: 'User-chosen local data root',
      body: 'Choose a local data folder during setup. Download models when you need them.',
    },
    permissions: {
      title: 'Declared, isolated app access',
      body: 'Check declared capabilities before installing. Access to an integration also requires permission for that operation.',
    },
    resilience: {
      title: 'Offline availability',
      body: 'First sign-in requires a network. With a valid local sign-in, prepared local models can work offline. Cloud services and remote connections still require a network.',
      link: 'Open Account & Host Center',
    },
    signing: {
      title: 'Open source and release checks',
      body: 'Inspect the source, installer SHA-256 digest and signed update manifest. Windows beta installers currently lack an Authenticode signature.',
      link: 'Code Signing & Verification Policy',
    },
  },
};

export function PlatformPage() {
  const [locale, setLocale] = usePublicPageLocale();
  const [selectedCapability, setSelectedCapability] = useState<CapabilityId>('text.generate');
  const labMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = labMenuRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLButtonElement>(`button[data-capability="${selectedCapability}"]`);
    if (!activeBtn) return;
    const btnTop = activeBtn.offsetTop;
    const btnBottom = btnTop + activeBtn.offsetHeight;
    if (btnTop < container.scrollTop) {
      container.scrollTop = Math.max(0, btnTop - 16);
    } else if (btnBottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = btnBottom - container.clientHeight + 16;
    }
  }, [selectedCapability]);
  const copy = PLATFORM_COPY[locale];
  const capLabels = PLATFORM_CAPABILITY_LABELS[locale];
  const links = useResolvedPublicLinks(locale);

  usePublicDocumentMetadata(copy.metaTitle, copy.metaDescription, '/platform', locale);

  const capabilityStats = useMemo(() => {
    return ACTIVE_CAPABILITIES.map(({ id, group }) => {
      const sample = CAPABILITY_SAMPLES[id];
      return {
        id,
        group,
        label: capLabels[id] ?? id,
        tagline: sample.tagline[locale],
        sampleKind: sample.sampleKind,
      };
    });
  }, [capLabels, locale]);

  const selectedItem = capabilityStats.find((item) => item.id === selectedCapability)!;

  return (
    <PublicSiteShell
      locale={locale}
      onLocaleChange={setLocale}
      activePath="/platform"
      shellClassName="public-platform-page"
    >
      {/* Prologue: The Stack Inversion Thesis + 2.5D Interactive Simulation Stage */}
      <section className="public-hero-section public-platform-hero">
        <div className="story-container">
          <div className="public-hero-header public-platform-vision-header">
            <span className="public-eyebrow">{copy.eyebrow}</span>
            <h1>{copy.title}</h1>
            <p className="public-hero-lead">{copy.lead}</p>
            <div className="public-hero-actions">
              <Link to={links.downloadUrl} className="story-button">
                <span>{copy.downloadCta}</span>
              </Link>
              <a href="#topology" className="story-button story-button-outline">
                <span>{copy.roadmapCta}</span>
              </a>
              <div className="public-platform-reference-links">
                <a href={links.githubUrl} className="story-link">
                  <span>{copy.sourceCta}</span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
                <a href={links.protocolUrl} className="story-link">
                  <span>{copy.specCta}</span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>

          <PlatformStackStage locale={locale} copy={copy} />
        </div>
      </section>

      {/* Chapter 01: Full-Sensory 20-Capability Panoramic Matrix + Live Router & Telemetry */}
      <section id="capabilities" className="public-page-section public-section-tinted public-capabilities-section" aria-labelledby="capabilities-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.matrixEyebrow}</span>
            <h2 id="capabilities-heading">{copy.matrixTitle}</h2>
            <p>{copy.matrixLead}</p>
          </header>

          {/* Nimi Lab Layout: Narrow Left Capability Sidebar (232px) + Right Top Diagram & Bottom Explanation */}
          <div className="platform-capability-atlas platform-sensory-console" role="region" aria-label={copy.capabilityGroupsLabel} data-group={selectedItem.group}>
            <aside className="platform-lab-sidebar" aria-label={copy.capabilityFiltersLabel}>
              <div className="platform-lab-sidebar-head">
                <span className="platform-lab-traffic" aria-hidden="true">
                  <i /><i /><i />
                </span>
                <strong>{locale === 'zh' ? 'Nimi Lab · 能力目录' : 'Nimi Lab · Capabilities'}</strong>
                <code>20</code>
              </div>

              <div className="platform-lab-sidebar-scroll" ref={labMenuRef} role="group" aria-label={copy.capabilityFiltersLabel}>
                {CAPABILITY_GROUPS.map((group) => {
                  const domainItems = capabilityStats.filter((item) => item.group === group);
                  return (
                    <div key={group} className="platform-lab-menu-group">
                      <p className="platform-lab-group-label">{copy.groups[group].title}</p>
                      <div className="platform-lab-menu-list">
                        {domainItems.map((item) => {
                          const Icon = SAMPLE_ICONS[item.id];
                          const isSelected = item.id === selectedCapability;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              data-capability={item.id}
                              className={isSelected ? 'is-active' : undefined}
                              aria-pressed={isSelected}
                              aria-controls="platform-capability-sample"
                              onClick={() => setSelectedCapability(item.id)}
                            >
                              <Icon size={14} aria-hidden="true" />
                              <span>{item.label}</span>
                              <i className="platform-lab-row-dot" aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="platform-lab-sidebar-foot">
                <small>{copy.textSubFeaturesLabel}</small>
              </div>
            </aside>

            <section className="platform-lab-main" id="platform-capability-sample" aria-labelledby="capability-sample-heading">
              <PlatformCapabilityPreview
                key={selectedItem.id}
                capability={selectedItem.id}
                locale={locale}
                title={selectedItem.label}
                headingId="capability-sample-heading"
                routeCounts={(
                  <PlatformCapabilityRouteCounts capability={selectedItem.id} locale={locale} />
                )}
              />
            </section>
          </div>

          <p className="platform-cost-footnote">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>
              <strong>{copy.costBoundaryTitle}{locale === 'zh' ? '：' : ': '}</strong>
              {copy.costBoundaryBody}
            </span>
          </p>
        </div>
      </section>

      {/* Chapter 02: Zero-Exposure Integration Broker & Ecosystem Interop */}
      <section id="integrations" className="public-page-section public-platform-integrations-section" aria-labelledby="platform-integrations-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.integrationsEyebrow}</span>
            <h2 id="platform-integrations-heading">{copy.integrationsTitle}</h2>
            <p>{copy.integrationsLead}</p>
          </header>

          <PlatformIntegrationsSection locale={locale} />
        </div>
      </section>

      {/* Chapter 03: Memory & Identity — Interactive Three-Domain Flow & Hard Isolation */}
      <section id="domains" className="public-page-section public-section-tinted" aria-labelledby="domains-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.domainsEyebrow}</span>
            <h2 id="domains-heading">{copy.domainsTitle}</h2>
            <p>{copy.domainsLead}</p>
          </header>

          <PlatformMemoryIdentitySection
            locale={locale}
            domains={copy.domains}
            ownsLabel={copy.domainsOwnsLabel}
            boundaryLabel={copy.domainsBoundaryLabel}
          />

          <p className="public-platform-source-note">{copy.openSourceBoundary}</p>
        </div>
      </section>

      {/* Chapter 04: Continuum Across Surfaces — Spatial Viewport Projection Hub */}
      <section id="topology" className="public-page-section" aria-labelledby="topology-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.topologyEyebrow}</span>
            <h2 id="topology-heading">{copy.topologyTitle}</h2>
            <p>{copy.topologyLead}</p>
          </header>

          <PlatformContinuumSection locale={locale} stages={copy.topologyStages} />
        </div>
      </section>

      {/* Chapter 05: Sovereign Bedrock Interactive Console */}
      <section id="trust" className="public-page-section public-section-tinted" aria-labelledby="trust-heading">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.trustEyebrow}</span>
            <h2 id="trust-heading">{copy.trustTitle}</h2>
            <p>{copy.trustLead}</p>
          </header>

          <PlatformSovereignConsole
            locale={locale}
            dataRoot={copy.dataRoot}
            permissions={copy.permissions}
            resilience={copy.resilience}
            signing={copy.signing}
          />

          <aside className="public-info-card public-adaptation-cta public-platform-dev-handoff">
            <div>
              <h3>
                {locale === 'zh'
                  ? '想让你的应用用上这套个人后端？'
                  : 'Ready to build on this personal backend?'}
              </h3>
              <p>
                {locale === 'zh'
                  ? '保留现有业务后端，让用户通过自己的电脑调用本地或云端模型。云端用量计入用户配置的服务，应用无需保管密钥。可以先用 AI 编程工具做只读评估。'
                  : 'Keep your servers and let users run local or cloud models through their own PCs. Users manage cloud costs and credentials. Start with a read-only assessment using your coding agent.'}
              </p>
            </div>
            <Link to={withLocaleQuery('/developers', locale)} className="story-button">
              <span>{locale === 'zh' ? '前往开发者中心' : 'Explore Developers'}</span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </aside>
        </div>
      </section>
    </PublicSiteShell>
  );
}
