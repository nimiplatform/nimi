import type { ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, Clipboard, Code2, Compass, Laptop, Monitor, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react';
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
    scope: 'Choose the Beta installer for your computer. Upgrading from 0.3.0? Save your work, export important data and use the full installer. There is no automatic update from 0.3.0.',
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
    scope: '请选择适合这台电脑的 Beta 安装包。从 0.3.0 升级请先保存工作、导出重要资料，再使用完整安装包。0.3.0 不会自动更新。',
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
        body: 'macOS 打开 .pkg 并按向导安装。Windows 从官方 0.3.0 升级时，请先退出 Home 和所有应用，保留原目录和服务，再运行已核对的 .exe 覆盖安装。',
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
        body: 'On macOS, open the .pkg and follow the installer. To upgrade the official Windows 0.3.0 installation, quit Home and all apps, leave the existing folder and service in place, then run the verified .exe.',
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
  showWebHome = false,
  renderWebHomeLink,
}: {
  locale: WebLocale;
  initialPlatform?: DetectedPlatform;
  showWebHome?: boolean;
  renderWebHomeLink?: (props: { to: string; className: string; children: ReactNode }) => ReactNode;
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
  const webHomeTarget = withLocaleQuery('/account/apps', locale);
  const webHomeChildren = (
    <>
      <span className="download-resource-icon"><Compass size={21} aria-hidden="true" /></span>
      <span className="download-resource-copy">
        <strong>{locale === 'zh' ? '进入 Nimi Home' : 'Open Nimi Home'}</strong>
        <small>
          {locale === 'zh'
            ? '在主电脑安装 Nimi 后，可以从浏览器打开应用、查看接入状态。'
            : 'After installing Nimi on your primary PC, open apps and check access status from your browser.'}
        </small>
      </span>
      <ArrowRight size={16} aria-hidden="true" />
    </>
  );

  return (
    <>
      <div className="download-hero">
        <div className="download-hero-copy">
          <h1 tabIndex={-1}>{page.title}</h1>
          <p id="preview-scope" className="download-scope">
            {page.scope} {page.desktop.signInRequirement}
          </p>
          <p id="preview-warning" className="download-warning">
            <TriangleAlert size={18} aria-hidden="true" />
            <span>{page.warning}</span>
          </p>
          <div className="download-hero-actions">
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
          {detectedPlatform === 'mobile' ? (
            <div className="download-mobile-callout" role="status">
              <p>{onboarding.mobileHint}</p>
              <button type="button" className="story-button story-button-outline" onClick={copyDownloadUrl}>
                {copiedLink ? <Check size={15} aria-hidden="true" /> : <Clipboard size={15} aria-hidden="true" />}
                <span>{copiedLink ? onboarding.copiedLinkLabel : onboarding.copyLinkLabel}</span>
              </button>
              <span className="sr-only" role="status" aria-live="polite">
                {copiedLink
                  ? onboarding.copiedLinkLabel
                  : copyLinkFailed
                    ? (locale === 'zh' ? '复制链接失败，请手动复制。' : 'Could not copy link. Please copy it manually.')
                    : ''}
              </span>
              {copyLinkFailed ? (
                <p role="alert">
                  {locale === 'zh' ? '复制链接失败，请手动复制。' : 'Could not copy link. Please copy it manually.'}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <section className="download-group" aria-label={page.title}>
        <div className="download-card-grid">
          <section className="download-panel" aria-labelledby="download-desktop">
            <h2 id="download-desktop">{page.desktop.title}</h2>
            <p className="download-sign-in">{page.desktop.signInRequirement}</p>
            <dl className="download-platform-list">
              {DESKTOP_PLATFORMS.map(({ id, name, icon: Icon, asset }) => {
                const recommended = Boolean(asset && detectedPlatform === id);
                return (
                  <div
                    className={`download-platform-row${asset ? '' : ' is-unavailable'}${recommended ? ' is-recommended' : ''}`}
                    key={id}
                  >
                    <dt id={`download-${id}`}>
                      <span className="download-platform-icon"><Icon size={22} aria-hidden="true" /></span>
                      <span className="download-platform-name">
                        <span className="download-platform-title-row">
                          {name}
                          {recommended ? (
                            <span className="download-recommended-pill">{onboarding.recommendedBadge}</span>
                          ) : null}
                        </span>
                        {asset ? <small id={`requirements-${id}`}>{page.requirements[id]} · v{asset.version}</small> : null}
                      </span>
                    </dt>
                    <dd id={asset ? undefined : `requirements-${id}`} className="download-platform-action">
                      {asset ? (
                        <a
                          id={`installer-${id}`}
                          className="download-installer"
                          href={asset.url}
                          aria-labelledby={`installer-${id} download-${id}`}
                          aria-describedby={id === 'windows' ? 'requirements-windows preview-warning' : 'requirements-macos'}
                        >
                          {shared.download}
                          <ArrowDownToLine size={15} aria-hidden="true" />
                        </a>
                      ) : <span className="download-unavailable">{page.requirements.linux}</span>}
                    </dd>
                  </div>
                );
              })}
            </dl>
            {macosInstaller && <p className="download-intel-note">{onboarding.intelMacNote}</p>}
          </section>

          <section className="download-panel" aria-labelledby="download-resources">
            <h2 id="download-resources">{shared.docs}</h2>
            <div className="download-resource-list">
              {showWebHome ? (
                renderWebHomeLink ? (
                  renderWebHomeLink({ to: webHomeTarget, className: 'download-resource-row', children: webHomeChildren })
                ) : (
                  <Link className="download-resource-row" to={webHomeTarget}>
                    {webHomeChildren}
                  </Link>
                )
              ) : null}
              <Link reloadDocument className="download-resource-row" to={withLocaleQuery('/code-signing', locale)}>
                <span className="download-resource-icon"><ShieldCheck size={21} aria-hidden="true" /></span>
                <span className="download-resource-copy">
                  <strong>{page.installationGuide}</strong>
                  <small>SHA-256 · Ed25519</small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
              <a className="download-resource-row" href={NIMI_SECURITY_ADVISORY_URL}>
                <span className="download-resource-icon"><TriangleAlert size={21} aria-hidden="true" /></span>
                <span className="download-resource-copy">
                  <strong>{shared.security}</strong>
                  <small>{shared.securityAdvisoryDetail}</small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
              <a className="download-resource-row" href={NIMI_REPOSITORY_URL}>
                <span className="download-resource-icon"><Code2 size={21} aria-hidden="true" /></span>
                <span className="download-resource-copy">
                  <strong>{shared.source}</strong>
                  <small>nimiplatform/nimi</small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            </div>
          </section>
        </div>

        <section className="download-onboarding-card" aria-labelledby="download-onboarding-heading">
          <h2 id="download-onboarding-heading">{onboarding.guideTitle}</h2>
          <div className="download-onboarding-grid">
            {onboarding.steps.map((step) => (
              <article key={step.title} className="download-onboarding-step">
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </article>
            ))}
          </div>
        </section>
      </section>
    </>
  );
}
