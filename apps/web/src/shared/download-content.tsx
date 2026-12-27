import { Button, InlineAlert, NimiText } from '@nimiplatform/kit/ui';
import { HomeRecessedWell, HomeSettingsHeading } from '@nimiplatform/home-shell-ui';
import { ArrowDownToLine, ArrowUpRight, Check, Clipboard, Code2, Laptop, Monitor, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { withLocaleQuery, type WebLocale } from './locale.js';
import { useCopyFeedback } from './use-copy-feedback.js';
import {
  useDownloadPlatform,
  macosInstaller,
  windowsInstaller,
  NIMI_RELEASES_URL,
  NIMI_REPOSITORY_URL,
  NIMI_SECURITY_ADVISORY_URL,
  type DetectedPlatform,
} from './download-assets.js';

export type DownloadPageMeta = {
  title: string;
  description: string;
  canonical: string;
};

export type DownloadCopy = {
  meta: DownloadPageMeta;
  title: string;
  windowsAction: string;
  macosAction: string;
  releaseAction: string;
  scope: string;
  warning: string;
  installationGuide: string;
  desktop: { title: string; signInRequirement: string };
  requirements: Record<'windows' | 'macos' | 'linux', string>;
};

export type DownloadResourceLabels = {
  download: string;
  docs: string;
  security: string;
  source: string;
  securityAdvisoryDetail: string;
};

export const DOWNLOAD_RESOURCE_LABELS: Readonly<Record<WebLocale, DownloadResourceLabels>> = {
  en: {
    download: 'Download',
    docs: 'Documentation',
    security: 'Security',
    source: 'Source code',
    securityAdvisoryDetail: 'Private vulnerability report',
  },
  zh: {
    download: '下载',
    docs: '文档',
    security: '安全报告',
    source: '源代码',
    securityAdvisoryDetail: '私下提交漏洞',
  },
};

export const DOWNLOAD_COPY: Readonly<Record<WebLocale, DownloadCopy>> = {
  en: {
    meta: {
      title: 'Download Nimi | Release status',
      description:
        'Find Nimi installers, platform requirements, and release verification guidance.',
      canonical: 'https://nimi.ai/download',
    },
    title: 'Download Nimi',
    scope: 'Choose the Beta installer for your computer. Save your work and quit Home and all Nimi apps before installing.',
    windowsAction: 'Download for Windows x86_64 (.exe)',
    macosAction: 'Download for Apple Silicon Mac (.pkg)',
    releaseAction: 'View metadata & assets on GitHub Releases',
    warning: 'The Windows Beta installer has no Authenticode signature and may trigger SmartScreen. Compare its SHA-256 with the GitHub release before running it. Stop if they differ. Do not install a development root certificate or turn off security controls.',
    installationGuide: 'Installation and verification',
    desktop: {
      title: 'Nimi Desktop',
      signInRequirement: 'On first launch, sign in to your Nimi account in your browser.',
    },
    requirements: {
      windows: `Windows ${windowsInstaller?.minimumOsVersion} or later · x86_64`,
      macos: `macOS ${macosInstaller?.minimumOsVersion} or later · Apple Silicon`,
      linux: 'No installer',
    },
  },
  zh: {
    meta: {
      title: '下载 Nimi | 发布状态',
      description: '获取 Nimi 安装包，查看系统要求与版本校验说明。',
      canonical: 'https://nimi.ai/download',
    },
    title: '下载 Nimi',
    scope: '请选择适合这台电脑的 Beta 安装包。安装前请保存工作，退出 Home 和所有 Nimi 应用。',
    windowsAction: '下载 Windows x86_64 安装包 (.exe)',
    macosAction: '下载 Apple Silicon Mac 安装包 (.pkg)',
    releaseAction: '在 GitHub Releases 查看发布文件与校验元数据',
    warning: 'Windows Beta 安装包尚无 Authenticode 签名，可能触发 SmartScreen 提示。运行前请核对 GitHub 发布页的 SHA-256，若不一致请停止安装。请勿为此安装开发根证书或关闭系统防护。',
    installationGuide: '安装说明与校验',
    desktop: {
      title: 'Nimi 桌面版',
      signInRequirement: '首次使用需在浏览器登录 Nimi 账号。',
    },
    requirements: {
      windows: `Windows ${windowsInstaller?.minimumOsVersion} 或更高版本 · x86_64`,
      macos: `macOS ${macosInstaller?.minimumOsVersion} 或更高版本 · Apple Silicon`,
      linux: '暂无安装包',
    },
  },
};

const DESKTOP_PLATFORMS = [
  { id: 'windows', name: 'Windows', icon: Monitor, asset: windowsInstaller },
  { id: 'macos', name: 'macOS', icon: Laptop, asset: macosInstaller },
  { id: 'linux', name: 'Linux', icon: Terminal, asset: null },
] as const;

export const DOWNLOAD_ONBOARDING_STEPS: Readonly<Record<WebLocale, {
  recommendedBadge: string;
  mobileHint: string;
  copyLinkLabel: string;
  copiedLinkLabel: string;
  intelMacNote: string;
  guideTitle: string;
  steps: ReadonlyArray<{ title: string; body: string }>;
}>> = {
  zh: {
    recommendedBadge: '当前设备推荐',
    mobileHint: '你正在手机或平板上浏览。Nimi Beta 需安装在 Mac 或 Windows 电脑上，可复制下载页链接并在电脑上打开。',
    copyLinkLabel: '复制下载页链接',
    copiedLinkLabel: '下载页链接已复制',
    intelMacNote: 'macOS 安装包当前仅支持 Apple Silicon（M 系列芯片），暂未提供 Intel Mac 构建。',
    guideTitle: '三步完成安装与首次启动',
    steps: [
      {
        title: '01 · 下载并运行安装程序',
        body: 'macOS 打开 .pkg 并按向导安装。Windows 请先核对 SHA-256，确认一致后运行 .exe。',
      },
      {
        title: '02 · 在浏览器登录 Nimi 账号',
        body: '首次启动 Nimi Home 会打开浏览器完成登录，将账号连接到这台电脑。',
      },
      {
        title: '03 · 配置模型并开启伙伴对话',
        body: '在 Nimi Home 中选择本机模型或填入自有云服务密钥，即可开始对话或从桌面目录安装应用。',
      },
    ],
  },
  en: {
    recommendedBadge: 'Recommended for this device',
    mobileHint: 'You’re browsing on a mobile device. Nimi Beta installs on a desktop computer—copy this page link to open on your Mac or Windows PC.',
    copyLinkLabel: 'Copy download link for desktop',
    copiedLinkLabel: 'Download link copied',
    intelMacNote: 'The macOS installer currently requires Apple silicon; Intel Macs are not supported in this Beta.',
    guideTitle: 'Install & get started in 3 steps',
    steps: [
      {
        title: '01 · Run the desktop installer',
        body: 'On macOS, open the .pkg and follow the installer. On Windows, verify the SHA-256 before running the .exe.',
      },
      {
        title: '02 · Sign in via your browser',
        body: 'On first launch, Nimi Home opens your browser to sign in and connect your account to this computer.',
      },
      {
        title: '03 · Configure AI & explore apps',
        body: 'Set up a local model or connect your own cloud service key inside Nimi Home, then start chatting or install catalog apps.',
      },
    ],
  },
};

export function DownloadPageContent({
  locale,
  initialPlatform,
}: {
  locale: WebLocale;
  initialPlatform?: DetectedPlatform;
}) {
  const page = DOWNLOAD_COPY[locale];
  const shared = DOWNLOAD_RESOURCE_LABELS[locale];
  const onboarding = DOWNLOAD_ONBOARDING_STEPS[locale];
  const detectedPlatform = useDownloadPlatform(initialPlatform);
  const { copyText: copyDownloadLinkText, status: downloadCopyStatus } = useCopyFeedback(2000);
  const copiedLink = downloadCopyStatus === 'copied';
  const copyLinkFailed = downloadCopyStatus === 'error';

  const copyDownloadUrl = () => {
    void copyDownloadLinkText('https://nimi.ai/download');
  };

  const showWindowsHeroCta = detectedPlatform === 'windows' || detectedPlatform === null;
  const showMacosHeroCta = detectedPlatform === 'macos' || detectedPlatform === null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div id="preview-scope">
        <HomeSettingsHeading title={page.title} description={`${page.scope} ${page.desktop.signInRequirement}`} />
      </div>
      <div id="preview-warning">
        <InlineAlert tone="warning">{page.warning}</InlineAlert>
      </div>
      <div className="flex flex-wrap gap-2">
        {showWindowsHeroCta && windowsInstaller ? (
          <a
            className="release-primary-action"
            href={windowsInstaller.url}
            aria-describedby="preview-scope preview-warning"
          >
            <ArrowDownToLine size={17} aria-hidden="true" />
            <span>{page.windowsAction} · v{windowsInstaller.version}</span>
          </a>
        ) : null}
        {showMacosHeroCta && macosInstaller ? (
          <a
            className="release-primary-action"
            href={macosInstaller.url}
            aria-describedby="preview-scope"
          >
            <ArrowDownToLine size={17} aria-hidden="true" />
            <span>{page.macosAction} · v{macosInstaller.version}</span>
          </a>
        ) : null}
        <a
          className="release-secondary-action"
          href={NIMI_RELEASES_URL}
          aria-describedby="preview-scope preview-warning"
        >
          <span>{page.releaseAction}</span>
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      </div>
      {detectedPlatform === 'mobile' && (
        <HomeRecessedWell className="space-y-2 text-sm" role="status">
          <p>{onboarding.mobileHint}</p>
          <Button type="button" size="sm" onClick={copyDownloadUrl}
            leadingIcon={copiedLink ? <Check size={15} aria-hidden /> : <Clipboard size={15} aria-hidden />}>
            {copiedLink ? onboarding.copiedLinkLabel : onboarding.copyLinkLabel}
          </Button>
          {copyLinkFailed && <p role="alert">{locale === 'zh' ? '复制链接失败，请手动复制。' : 'Could not copy link. Please copy it manually.'}</p>}
        </HomeRecessedWell>
      )}
      <section className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" aria-label={page.title}>
        <HomeRecessedWell as="section" aria-labelledby="download-desktop">
          <NimiText as="h2" role="section-title" id="download-desktop">{page.desktop.title}</NimiText>
          <dl className="mt-2 divide-y divide-[var(--nimi-border-subtle)]">
            {DESKTOP_PLATFORMS.map(({ id, name, icon: Icon, asset }) => {
              const recommended = Boolean(asset && detectedPlatform === id);
              return (
                <div
                  className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-3"
                  key={id}
                >
                  <dt className="flex min-w-0 flex-1 basis-48 items-center gap-3" id={`download-${id}`}>
                    <span className="shrink-0 text-[var(--nimi-text-secondary)]"><Icon size={22} aria-hidden="true" /></span>
                    <span className="flex min-w-0 flex-col gap-1 text-xs text-[var(--nimi-text-secondary)]">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-[var(--nimi-text-primary)]">
                        {name}
                        {recommended ? (
                          <span className="rounded-full bg-[var(--nimi-status-success-soft-bg)] px-2 text-xs text-[var(--nimi-status-success-soft-text)]">{onboarding.recommendedBadge}</span>
                        ) : null}
                      </span>
                      {asset ? <small className="text-xs" id={`requirements-${id}`}>{page.requirements[id]} · v{asset.version}</small> : null}
                    </span>
                  </dt>
                  <dd id={asset ? undefined : `requirements-${id}`} className="text-xs text-[var(--nimi-text-muted)]">
                    {asset ? (
                      <a
                        id={`installer-${id}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-1.5 text-sm font-medium text-[var(--nimi-text-primary)] hover:bg-[var(--nimi-surface-active)]"
                        href={asset.url}
                        aria-labelledby={`installer-${id} download-${id}`}
                        aria-describedby={id === 'windows' ? 'requirements-windows preview-warning' : 'requirements-macos'}
                      >
                        {shared.download}
                        <ArrowDownToLine size={15} aria-hidden="true" />
                      </a>
                    ) : <span className="text-xs">{page.requirements.linux}</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
          {macosInstaller && <NimiText role="helper">{onboarding.intelMacNote}</NimiText>}
        </HomeRecessedWell>
        <HomeRecessedWell as="section" aria-labelledby="download-resources">
          <NimiText as="h2" role="section-title" id="download-resources">{shared.docs}</NimiText>
          <div className="mt-2 divide-y divide-[var(--nimi-border-subtle)]">
            <Link reloadDocument className="flex items-center gap-3 py-3 text-sm hover:text-[var(--nimi-status-info-soft-text)]" to={withLocaleQuery('/code-signing', locale)}>
              <span className="shrink-0 text-[var(--nimi-text-secondary)]"><ShieldCheck size={21} aria-hidden="true" /></span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 [&>small]:text-xs [&>small]:text-[var(--nimi-text-secondary)]">
                <strong>{page.installationGuide}</strong>
                <small>SHA-256 · Ed25519</small>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
            <a className="flex items-center gap-3 py-3 text-sm hover:text-[var(--nimi-status-info-soft-text)]" href={NIMI_SECURITY_ADVISORY_URL}>
              <span className="shrink-0 text-[var(--nimi-text-secondary)]"><TriangleAlert size={21} aria-hidden="true" /></span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 [&>small]:text-xs [&>small]:text-[var(--nimi-text-secondary)]">
                <strong>{shared.security}</strong>
                <small>{shared.securityAdvisoryDetail}</small>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
            <a className="flex items-center gap-3 py-3 text-sm hover:text-[var(--nimi-status-info-soft-text)]" href={NIMI_REPOSITORY_URL}>
              <span className="shrink-0 text-[var(--nimi-text-secondary)]"><Code2 size={21} aria-hidden="true" /></span>
              <span className="flex min-w-0 flex-1 flex-col gap-1 [&>small]:text-xs [&>small]:text-[var(--nimi-text-secondary)]">
                <strong>{shared.source}</strong>
                <small>nimiplatform/nimi</small>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </HomeRecessedWell>
      </section>
      <section className="space-y-2" aria-labelledby="download-onboarding-heading">
        <NimiText as="h2" role="section-title" id="download-onboarding-heading">{onboarding.guideTitle}</NimiText>
        <div className="grid gap-3 md:grid-cols-3">
          {onboarding.steps.map(step => (
            <HomeRecessedWell key={step.title} as="article">
              <h3 className="mb-1.5 text-sm font-semibold">{step.title}</h3>
              <NimiText role="helper">{step.body}</NimiText>
            </HomeRecessedWell>
          ))}
        </div>
      </section>
    </div>
  );
}
