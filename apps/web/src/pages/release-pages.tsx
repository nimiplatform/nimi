import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, Clipboard, Code2, Compass, Laptop, Monitor, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { useCopyFeedback } from '../landing/components/use-copy-command.js';
import type { LandingLocale } from '../landing/i18n/locale.js';
import {
  PublicSiteFooter,
  PublicSiteHeader,
  PublicSiteLink,
  useResolvedPublicLinks,
} from './public-site-shell.js';
import { usePublicPageLocale } from './use-page-locale.js';
import { preventDecorativeDragStart } from '../prevent-decorative-drag.js';
import {
  detectVisitorPlatform,
  NIMI_MACOS_ASSET,
  NIMI_PUBLIC_BETA_ASSET_URL,
  NIMI_PUBLIC_BETA_VERSION,
  NIMI_RELEASES_URL,
  NIMI_REPOSITORY_URL,
  NIMI_WINDOWS_ASSET,
  type DetectedPlatform,
} from './download-assets.js';

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-positioning
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-owner-boundary
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-supported-completeness
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-028-release-tag-namespace
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-pkgrel-009
const REPOSITORY_URL = NIMI_REPOSITORY_URL;
const RELEASES_URL = NIMI_RELEASES_URL;
const PUBLIC_BETA_VERSION = NIMI_PUBLIC_BETA_VERSION;
const PUBLIC_BETA_ASSET_URL = NIMI_PUBLIC_BETA_ASSET_URL;
const SECURITY_ADVISORY_URL = `${REPOSITORY_URL}/security/advisories/new`;
const DOCS_URL = 'https://docs.nimi.ai';

type PageMeta = {
  title: string;
  description: string;
  canonical: string;
};

type SharedCopy = {
  skipToContent: string;
  backHome: string;
  download: string;
  policy: string;
  source: string;
  docs: string;
  security: string;
  privacy: string;
  terms: string;
  language: string;
  english: string;
  chinese: string;
  switchEnglish: string;
  switchChinese: string;
  currentStatus: string;
  reviewed: string;
  securityAdvisoryDetail: string;
  securityEmailDetail: string;
};

type TextSection = {
  title: string;
  paragraphs: ReadonlyArray<string>;
  items?: ReadonlyArray<string>;
};

type DownloadCopy = {
  meta: PageMeta;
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

type PolicyCopy = {
  meta: PageMeta;
  kicker: string;
  title: string;
  intro: string;
  statusTitle: string;
  statusBody: string;
  status: TextSection;
  attributionTitle: string;
  attributionIntro: string;
  attribution: string;
  attributionPending: string;
  scope: TextSection;
  upstream: TextSection;
  build: TextSection;
  team: TextSection;
  access: TextSection;
  metadata: TextSection;
  metadataBlocker: string;
  verificationTitle: string;
  verificationIntro: string;
  verificationChecks: ReadonlyArray<string>;
  privacy: TextSection;
  system: TextSection;
  uninstall: TextSection;
  historical: TextSection;
  incident: TextSection;
  license: TextSection;
  linksTitle: string;
};

type PublicPageCopy = {
  shared: SharedCopy;
  download: DownloadCopy;
  policy: PolicyCopy;
};

const EN_COPY: PublicPageCopy = {
  shared: {
    skipToContent: 'Skip to main content',
    backHome: 'Nimi home',
    download: 'Download',
    policy: 'Code signing policy',
    source: 'Source code',
    docs: 'Documentation',
    security: 'Security',
    privacy: 'Privacy Policy',
    terms: 'Terms',
    language: 'Language',
    english: 'English',
    chinese: '中文',
    switchEnglish: 'Switch language to English',
    switchChinese: 'Switch language to Chinese',
    currentStatus: 'Current status',
    reviewed: "Release status updated October 14, 2026",
    securityAdvisoryDetail: 'Private vulnerability report',
    securityEmailDetail: 'Private security contact',
  },
  download: {
    meta: {
      title: 'Download Nimi | Release status',
      description:
        'Find Nimi installers, platform requirements, and release verification guidance.',
      canonical: 'https://nimi.ai/download',
    },
    title: 'Download Nimi',
    scope: `Public Beta v${PUBLIC_BETA_VERSION} for Apple Silicon Macs and Windows x86_64.`,
    windowsAction: 'Download for Windows x86_64 (.exe)',
    macosAction: 'Download for Apple Silicon Mac (.pkg)',
    releaseAction: 'View metadata & assets on GitHub Releases',
    warning: 'Windows install note: if SmartScreen shows “Windows protected your PC”, click “More info → Run anyway” to continue. The Windows Beta installer has no Authenticode signature. Do not install a development root certificate or turn off OS security controls to run it.',
    installationGuide: 'Installation and verification',
    desktop: {
      title: 'Nimi Desktop',
      signInRequirement: 'On first launch, sign in to your Nimi account in your browser.',
    },
    requirements: {
      windows: 'Windows 10 (2004) or later · x86_64',
      macos: 'macOS 13 or later · Apple Silicon',
      linux: 'No installer',
    },
  },
  policy: {
    linksTitle: 'Official links',
    meta: {
      title: 'Code signing policy | Nimi',
      description:
        "Nimi code signing policy: current Public Beta signing and metadata verification posture, planned SignPath attribution, artifact scope, and release controls.",
      canonical: 'https://nimi.ai/code-signing',
    },
    kicker: 'Trust and release integrity',
    title: 'Code signing policy',
    intro:
      "This policy defines the code-signing and release-verification boundaries for artifacts built from the Nimi open-source repository. It explains how the current Public Beta (nimi/v0.2.4) establishes trust and distinguishes current controls from planned Windows Authenticode signing via SignPath.",
    statusTitle: "Public Beta verification and Windows signing status",
    statusBody:
      "The current Beta provides signed update manifests for macOS arm64 and Windows x86_64. Windows installers are published without Authenticode signing; they carry no SignPath signature.",
    status: {
      title: 'Status',
      paragraphs: [
        "On October 14, 2026, Nimi published the immutable public Beta prerelease nimi/v0.2.4 on GitHub Releases for macOS arm64 (Nimi-0.2.4-macos-arm64.pkg) and Windows x86_64 (Nimi-0.2.4-windows-amd64.exe). Both platforms publish build metadata and update manifests signed by Nimi; you can verify them with the Ed25519 platform public key in the repository (channel=beta, minimum OS versions macOS 13.0 and Windows 10 10.0.19041). Formal SignPath Windows code-signing integration is not yet active.",
        "Platform-signed metadata (Ed25519) binds the exact artifact SHA-256, size, and cohort, but it is not Windows Authenticode. The Windows x86_64 Beta installer in nimi/v0.2.4 is published without Windows Authenticode signing and never uses or requires any development self-signed certificate. Instead, the Windows Beta establishes protected-local trust by verifying the Ed25519-signed release metadata, the complete Windows installed inventory JSON, and protected Program Files ownership and locked bytes.",
        "For macOS arm64, the platform release workflow requires Apple Developer ID signing, notarization, and stapling for admitted PKG installers. On Windows, Authenticode-signed RC and Stable releases remain gated on connecting a formal production Authenticode signer. The beta channel remains independent from Stable, and arbitrary unsigned files never grant protected-local permissions.",
        'Until approval and production workflow integration are complete, Nimi does not claim or imply that SignPath or SignPath Foundation has signed any artifact.',
      ],
    },
    attributionTitle: 'Planned attribution',
    attributionIntro:
      'If the application is approved and the production signing workflow is enabled, Nimi plans to use the following attribution:',
    attribution: 'Free code signing provided by SignPath.io, certificate by SignPath Foundation.',
    attributionPending:
      "This attribution applies only after formal SignPath approval and production signing workflow integration. Current Windows Beta artifacts in nimi/v0.2.4 carry no Authenticode or SignPath signature.",
    scope: {
      title: 'Scope of signed artifacts',
      paragraphs: [
        "The current Beta signs product update manifests with the platform Ed25519 key. The previously stated initial SignPath application scope remains the Nimi-owned Windows x86_64 Runtime executable nimi.exe; publishing the Beta does not expand that separate planned signing scope.",
        "While Windows Authenticode signing is pending, the Windows Beta establishes protected-local trust through verified Ed25519 release metadata, the complete Windows installed inventory, and protected Program Files ownership and locked bytes. Nimi signs only its own reviewed public-source artifacts and never uses its signing identities to sign third-party Apps or upstream binaries.",
      ],
      items: [
        "Platform metadata signing (active in Beta): Ed25519-signed update manifests binding release installers, SHA-256 digests, sizes, cohorts, and the Windows installed inventory.",
        "Planned initial SignPath scope: the Nimi-owned Windows x86_64 Runtime executable nimi.exe.",
        "Third-party Apps, upstream binaries, installers, service helpers, repair helpers, and the Kit .node addon remain outside that initial SignPath request.",
      ],
    },
    upstream: {
      title: 'Third-party and upstream binaries',
      paragraphs: [
        "Nimi does not use its signing identity to sign third-party Apps or upstream binaries. Current Beta releases publish build/update metadata and the Windows installed inventory JSON rather than a standalone SBOM; future Authenticode-signed production releases will disclose included components through their accompanying license and SBOM materials.",
      ],
    },
    build: {
      title: 'Build origin and release process',
      paragraphs: [
        'The source repository is https://github.com/nimiplatform/nimi. GitHub Actions is the only production build system. Production signing does not accept arbitrary binaries uploaded from a developer workstation.',
        "Each release freezes the declared product or component version. Tags retain their owner prefix: nimi/v<version> for the complete Desktop + Runtime + Avatar product (such as nimi/v0.2.4), desktop/v<version> for Desktop, runtime/v<version> for Runtime, or the governed library prefix. Release stage is defined by the prerelease marker and signed metadata.channel (for example, channel=beta), not by tag suffix alone. Unsigned Windows Beta binaries are never promoted into Authenticode-signed RC or Stable releases.",
        "In the current Public Beta workflow, GitHub Actions builds the macOS arm64 PKG and Windows x86_64 installer, generates the platform build metadata and Windows installed inventory JSON, and signs the update manifests with the platform Ed25519 key. Unsigned Windows binaries are never retroactively signed or promoted into Stable.",
        'Every future SignPath signing request requires explicit human approval. Any production signing workflow and all build scripts live with the source and are reviewed through the repository contribution process.',
      ],
    },
    team: {
      title: 'Team roles',
      paragraphs: [
        'Nimi is currently a single-maintainer open-source project supported by the registered company Nimi Network Limited.',
      ],
      items: [
        'Authors / Committers: @snowzane authors and commits project changes.',
        'Reviewers: @snowzane reviews external contributions before merge.',
        'Signing Approvers: @snowzane is the designated sole signing approver; no production signing request can be made while the provider and protected workflow remain unavailable.',
        'Signing approval is an explicit release action. GitHub commit access alone does not approve a signing request, even while the same sole maintainer currently holds both responsibilities.',
      ],
    },
    access: {
      title: 'MFA and access control',
      paragraphs: [
        'The GitHub organization currently enforces MFA for its members. SignPath access has not been granted; no future SignPath membership or production-signing access may be granted until MFA is enabled and verified for that member.',
        'Signing-approver assignment is distinct from ordinary contribution permission, and every request requires the signing approver to act explicitly. SignPath and GitHub tokens are never committed to the repository. Before production activation, any signing credential must be restricted to the protected workflow.',
        "The protected SignPath signing environment and its manual approval rule are not yet configured, so Authenticode-signed Windows RC and Stable releases remain blocked until that integration is complete.",
      ],
    },
    metadata: {
      title: 'Artifact identity and metadata',
      paragraphs: [
        "The Beta’s signed update manifest binds the product version, channel, platform, component cohort, installer digest and size, and compatibility requirements. Build metadata and the Windows installed inventory are separate release assets. Future Authenticode signing additionally requires the declared PE identity, SHA-256 signature, and RFC 3161 timestamp.",
        "For the current Beta, release admission requires schema-valid, fresh, Ed25519-verified update manifests and exact inventory/hash matching; the release does not publish a separate standalone checksums text file or SBOM. Before a future Authenticode-signed Stable Windows release is admitted, the workflow must also verify every Authenticode signature and publish SHA-256 checksums, an SBOM, and accompanying verification materials; any signer, version, or hash mismatch blocks publication.",
      ],
    },
    metadataBlocker:
      "Formal SignPath Windows Authenticode signing is not yet integrated. Until that workflow is active, Windows Beta installers remain unsigned for Authenticode and are verified through Ed25519-signed release metadata and the installed file inventory.",
    verificationTitle: 'Verification instructions',
    verificationIntro:
      "Verify any downloaded Nimi installer before running it. For the current Public Beta (nimi/v0.2.4), Nimi-0.2.4-windows-amd64.exe has no Windows Authenticode signature; verify its SHA-256 digest and byte size against the Ed25519-signed Windows update manifest from the same release. Once Windows Authenticode signing is enabled for future production releases, also require the Authenticode checks below.",
    verificationChecks: [
      "Current Beta: Ed25519 signature on the update manifest verifies against the repository's platform public key, with channel=beta.",
      "Future Authenticode-signed releases: Authenticode Status is Valid and Publisher is SignPath Foundation (applicable only after formal SignPath enablement; current Windows Beta installers are unsigned).",
      "The asset version, platform, and minimum OS version (macOS 13.0 or Windows 10.0.19041) match the release metadata.",
      "The installer and metadata files came from https://nimi.ai/download or https://github.com/nimiplatform/nimi/releases.",
      "The file's SHA-256 digest and byte size match the release-owned build and update metadata JSON files attached to that same release.",
    ],
    privacy: {
      title: 'Privacy and network behavior',
      paragraphs: [
        'Local-first does not mean never online. Local features and local Runtime execution process eligible work on the device. When a user explicitly selects a cloud provider, the request content and required metadata are sent to that provider under its terms.',
        'Realm and account operations send the information needed for authentication, account management, ecosystem identity, and selected synchronization to Nimi Realm services. Website analytics, cookies, logs, and browser storage are governed by the Privacy Policy.',
      ],
    },
    system: {
      title: 'System changes',
      paragraphs: [
        "Current Public Beta (nimi/v0.2.4): The Windows x86_64 installer (Nimi-0.2.4-windows-amd64.exe) and macOS arm64 package (Nimi-0.2.4-macos-arm64.pkg) are full product installers rather than portable ZIPs. They install Desktop, Runtime, Avatar, and required system services/helpers into protected system locations (including Program Files on Windows).",
        "Windows Beta verification: The Windows Beta establishes protected-local trust using Ed25519-signed release metadata, the complete Windows installed inventory JSON, and protected Program Files permissions. It never installs a development self-signed certificate into LocalMachine Root or TrustedPublisher and never requires disabling OS security controls.",
        "User data separation: Models, dependencies, environments, app/account data, and scoped caches are stored under the user-selected nimi_data folder, separate from installed program files. Protected Runtime writes standard logs to stdout and best-effort failure events to the OS log (such as Windows Event Log).",
        "Historical preview/dev builds: Earlier withdrawn portable ZIPs and a retired Windows local-development service prototype used separate paths (%ProgramFiles%\\Nimi\\Runtime, %ProgramData%\\Nimi\\Runtime\\Protected, and a local-dev self-signed certificate). Those paths and certificates apply only to retired development builds and never to public releases.",
      ],
    },
    uninstall: {
      title: 'Uninstallation',
      paragraphs: [
        "For uninstalling or recovering a Public Beta installation, use the guidance and official support for that exact release. Historical development-prototype cleanup commands below apply only to those older builds.",
        "User data (nimi_data): The user-selected nimi_data root is preserved by default and is separate from program files. Delete its models, dependencies, environments, apps, accounts, scoped caches, or configured logs/audit roots only with explicit user intent after backing up needed data; deletion is irreversible.",
        "Historical Windows development prototype only: If you ran the earlier local-development service prototype, use an elevated PowerShell session to stop and delete the NimiRuntime service, remove %ProgramFiles%\\Nimi\\Runtime, and choose whether to preserve or remove %ProgramData%\\Nimi\\Runtime\\Protected (including memory.db and repair backups/sidecars). If that prototype installed a local-development certificate, remove it from LocalMachine Root and TrustedPublisher by its exact thumbprint (not applicable to Public Beta users).",
        "Historical withdrawn previews: If you downloaded the withdrawn portable Windows Runtime ZIP, close any running nimi.exe process and delete the extracted folder. For the retired source-local npm Kit package, run npm uninstall in that project.",
      ],
    },
    historical: {
      title: 'Historical unsigned releases',
      paragraphs: [
        "Earlier mixed repository-wide preview releases were withdrawn. Current public Beta releases use explicit product tags (such as nimi/v0.2.4) and signed platform metadata (channel=beta) to declare their exact scope and assets. Unsigned Windows Beta binaries are never described retroactively as Authenticode-signed and never become RC or Stable assets.",
        "Windows Authenticode status is determined per file through Authenticode verification, while release manifest integrity and channel assignment are verified through the release's Ed25519-signed metadata—never inferred from version strings, filenames, or publication dates alone.",
      ],
    },
    incident: {
      title: 'Revocation and incident response',
      paragraphs: [
        'SignPath Foundation or the project may revoke signing authorization after misuse, policy violation, or credential compromise. On a suspected signing incident, Nimi stops distribution, removes affected artifacts, investigates the release path, and publishes a security advisory before restoring distribution.',
        'Report signing or security concerns privately through GitHub Security Advisories or security@nimi.ai.',
      ],
    },
    license: {
      title: 'License and source boundary',
      paragraphs: [
        'Nimi-owned Windows artifacts in signing scope are built from the public repository code covered by OSI-approved Apache-2.0 or MIT licenses. The private Realm implementation is not in this public repository and is not included in signed Windows artifacts.',
        "Documentation and specification content uses its own content license and is not represented as the binary software license. Third-party components and their licenses remain separately governed and disclosed through the repository's license materials (and accompanying SBOM materials in future signed production releases).",
      ],
    },
  },
};

const ZH_COPY: PublicPageCopy = {
  shared: {
    skipToContent: '跳转到主要内容',
    backHome: 'Nimi 首页',
    download: '下载',
    policy: '代码签名政策',
    source: '源代码',
    docs: '文档',
    security: '安全报告',
    privacy: '隐私政策',
    terms: '服务条款',
    language: '语言',
    english: 'English',
    chinese: '中文',
    switchEnglish: '切换语言为英文',
    switchChinese: '切换语言为中文',
    currentStatus: '当前状态',
    reviewed: "发布状态更新于 2026 年 10 月 14 日",
    securityAdvisoryDetail: '私下提交漏洞',
    securityEmailDetail: '私下安全联系',
  },
  download: {
    meta: {
      title: '下载 Nimi | 发布状态',
      description: '获取 Nimi 安装包，查看系统要求与版本校验说明。',
      canonical: 'https://nimi.ai/download',
    },
    title: '下载 Nimi',
    scope: `公开 Beta v${PUBLIC_BETA_VERSION}，适用于 Apple Silicon Mac 和 Windows x86_64。`,
    windowsAction: '下载 Windows x86_64 安装包 (.exe)',
    macosAction: '下载 Apple Silicon Mac 安装包 (.pkg)',
    releaseAction: '在 GitHub Releases 查看发布文件与校验元数据',
    warning: 'Windows 安装提示：首次运行安装程序时若弹出“Windows 已保护你的电脑”，点击“更多信息 → 仍要运行”即可正常安装。Windows Beta 安装包尚无 Authenticode 签名。请勿为此安装开发根证书或关闭系统安全防护。',
    installationGuide: '安装说明与校验',
    desktop: {
      title: 'Nimi 桌面版',
      signInRequirement: '首次使用需在浏览器登录 Nimi 账号。',
    },
    requirements: {
      windows: 'Windows 10（2004）或更高版本 · x86_64',
      macos: 'macOS 13 或更高版本 · Apple Silicon',
      linux: '暂无安装包',
    },
  },
  policy: {
    linksTitle: '官方入口',
    meta: {
      title: '代码签名政策 | Nimi',
      description: "Nimi 代码签名政策：当前公开 Beta 的签名与元数据校验机制、计划中的 SignPath 归属、签名范围、发布控制与验证方法。",
      canonical: 'https://nimi.ai/code-signing',
    },
    kicker: '信任与发布完整性',
    title: '代码签名政策',
    intro: "本政策定义由 Nimi 开源仓库构建的发布制品的代码签名与校验边界，说明当前公开 Beta（nimi/v0.2.4）的信任建立方式，并将现行机制与计划接入的 SignPath Windows Authenticode 签名明确区分。",
    statusTitle: "公开 Beta 校验与 Windows 签名状态",
    statusBody: "当前 Beta 为 macOS arm64 与 Windows x86_64 提供签名更新清单。Windows 安装包尚无 Authenticode 签名，也没有 SignPath 签名。",
    status: {
      title: '当前状态',
      paragraphs: [
        "2026 年 10 月 14 日，Nimi 在官方 GitHub Releases 发布了不可变公开 Beta 预发布版 nimi/v0.2.4，提供 macOS arm64（Nimi-0.2.4-macos-arm64.pkg）与 Windows x86_64（Nimi-0.2.4-windows-amd64.exe）安装包。双平台均随附构建元数据，以及经仓库平台 Ed25519 公钥验签的更新清单（channel=beta，最低系统版本分别为 macOS 13.0 与 Windows 10 10.0.19041）。正式的 SignPath Windows 代码签名尚未启用。",
        "平台签名元数据（Ed25519）严格绑定制品的精确 SHA-256 哈希、文件大小与版本组合，但不等同于 Windows Authenticode 签名。nimi/v0.2.4 的 Windows x86_64 Beta 安装程序未进行 Authenticode 签名，也绝不使用或要求任何本地开发自签证书；它通过校验平台 Ed25519 签名元数据、完整 Windows 安装文件清单，以及受保护 Program Files 目录权限与只读锁定文件来建立受保护本地信任。",
        "在 macOS arm64 平台，发行流程要求准入的 PKG 安装包完成 Apple Developer ID 签名、公证与钉合（staple）。在 Windows 平台，具备 Authenticode 签名的 RC 与 Stable 正式版仍以接入正式生产签名服务为前提。beta 通道与 Stable 稳定通道相互独立，任意未签名文件绝不会获得受保护本地权限。",
        '在获批并接通生产签名流程前，Nimi 不会声称或暗示任何制品已由 SignPath 或 SignPath Foundation 签名。',
      ],
    },
    attributionTitle: '计划中的归属声明',
    attributionIntro: '如果申请获批并正式启用生产签名工作流，Nimi 计划使用以下归属语句：',
    attribution: 'Free code signing provided by SignPath.io, certificate by SignPath Foundation.',
    attributionPending: "上述归属声明仅在正式获批并接通 SignPath 生产签名工作流后适用。当前 nimi/v0.2.4 中的 Windows Beta 制品不包含 Authenticode 或 SignPath 签名。",
    scope: {
      title: '签名制品范围',
      paragraphs: [
        "当前 Beta 使用平台 Ed25519 密钥签署产品更新清单。此前公布的 SignPath 初始申请范围仍是 Nimi 自有的 Windows x86_64 Runtime 可执行文件 nimi.exe；Beta 发布不扩大这项独立的签名申请范围。",
        "在尚未接入 Windows Authenticode 签名期间，Windows Beta 通过平台 Ed25519 签名元数据、完整 Windows 安装清单及受保护 Program Files 目录权限建立受保护本地信任。Nimi 仅对经过审查的自有公开源码制品签名，绝不使用自身签名身份为第三方 App 或上游二进制文件签名。",
      ],
      items: [
        "平台元数据签名（当前 Beta 已启用）：使用 Ed25519 签署更新清单，绑定安装包、SHA-256 摘要、文件大小、组件组合与 Windows 安装文件清单。",
        "计划中的 SignPath 初始范围：Nimi 自有的 Windows x86_64 Runtime 可执行文件 nimi.exe。",
        "第三方 App、上游二进制、安装程序、服务与修复辅助程序，以及 Kit .node 扩展，均不在该 SignPath 初始申请范围内。",
      ],
    },
    upstream: {
      title: '第三方与上游二进制',
      paragraphs: ["Nimi 不使用自己的签名身份为第三方 App 或上游二进制文件签名。当前公开 Beta 发布构建/更新元数据与 Windows 安装文件清单，不单独附带独立 SBOM 文件；未来的生产级签名版本将通过随附的许可证与 SBOM 材料披露所含组件。"],
    },
    build: {
      title: '构建来源与发布流程',
      paragraphs: [
        '源代码仓库是 https://github.com/nimiplatform/nimi。GitHub Actions 是唯一的生产构建系统，生产签名不接受开发者工作站上传的任意二进制文件。',
        "每次发布均冻结所声明产品或组件的版本。标签保留归属前缀：完整 Desktop + Runtime + Avatar 产品为 nimi/v<version>（如 nimi/v0.2.4），Desktop 为 desktop/v<version>，Runtime 为 runtime/v<version>，各库使用各自受治理的组件前缀。发布阶段由预发布标记与签名元数据中的 metadata.channel（如 channel=beta）决定，而非仅看标签后缀。未进行 Authenticode 签名的 Windows Beta 二进制文件绝不会直接晋升为已签名的 RC 或 Stable 版本。",
        "在当前公开 Beta 发布流程中，GitHub Actions 构建 macOS arm64 PKG 与 Windows x86_64 安装程序，生成平台构建元数据与 Windows 安装文件清单，并使用平台 Ed25519 密钥签署更新清单。未签名的 Windows 二进制文件绝不会被追溯补签或直接晋升为稳定版。",
        '未来每次 SignPath 签名请求都必须由人工明确批准。任何生产签名工作流与全部构建脚本均随源码一起接受仓库代码审查。',
      ],
    },
    team: {
      title: '团队角色与审批职责',
      paragraphs: ['Nimi 目前是由已注册主体 Nimi Network Limited 支持的单维护者开源项目。'],
      items: [
        '作者与提交者（Authors / Committers）：@snowzane 负责项目代码的编写与提交。',
        '代码审查者（Reviewers）：@snowzane 在合并前审查外部贡献。',
        '签名审批人（Signing Approvers）：@snowzane 是指定的唯一签名审批人；在签名服务与受保护工作流启用前，无法发起任何生产签名请求。',
        '签名审批是一次明确的发布操作。GitHub 提交权限本身不等于批准签名请求，即便当前由同一名维护者兼任这两个角色。',
      ],
    },
    access: {
      title: '多因素认证与访问控制',
      paragraphs: [
        'GitHub 组织当前强制成员启用 MFA。SignPath 访问权限尚未授予；未来任何 SignPath 成员资格或生产签名权限都必须在该成员启用并验证 MFA 后方可授予。',
        '签名审批权限与普通代码贡献权限分离，每次签名请求均需审批人明确操作。SignPath 与 GitHub 令牌绝不提交进仓库；正式启用前，任何签名凭据都必须限制在受保护工作流内使用。',
        "受保护的 SignPath 签名环境及其人工审批规则尚未配置，因此具备 Authenticode 签名的 Windows RC 与 Stable 正式版在接入完成前保持阻断。",
      ],
    },
    metadata: {
      title: '制品身份与元数据校验',
      paragraphs: [
        "Beta 的签名更新清单绑定产品版本、通道、平台、组件组合、安装包摘要与大小，以及兼容性要求。构建元数据与 Windows 安装清单是另外的发布资产。后续 Authenticode 签名还需满足声明的 PE 身份、SHA-256 签名与 RFC 3161 时间戳要求。",
        "在当前 Beta 中，发布准入要求更新清单通过格式校验、时效检查与平台公钥 Ed25519 验签，并与制品哈希和安装清单精确匹配；当前版本不单独发布独立的 checksums 文本文件或 SBOM。在未来准入具备 Authenticode 签名的 Windows 稳定版前，工作流还必须在签名后复核所有 Authenticode 签名并发布 SHA-256 校验清单、SBOM 与配套校验材料；签名身份、版本或哈希任一不匹配均会阻断发布。",
      ],
    },
    metadataBlocker: "正式的 SignPath Windows Authenticode 签名工作流尚未接入。在该流程启用前，Windows Beta 安装包保持未签名状态，通过 Ed25519 签名元数据与安装文件清单校验建立信任。",
    verificationTitle: '安装包校验说明',
    verificationIntro: "运行下载的 Nimi 安装包前请先完成校验。当前公开 Beta（nimi/v0.2.4）中的 Nimi-0.2.4-windows-amd64.exe 尚无 Windows Authenticode 签名，请对照同一 Release 中经 Ed25519 签名的 Windows 更新清单核验其 SHA-256 摘要与字节大小。未来正式启用 Windows Authenticode 签名后，还需满足下列 Authenticode 校验项。",
    verificationChecks: [
      "当前 Beta：更新清单的 Ed25519 签名可通过仓库平台公钥验证，且 channel=beta。",
      "未来 Authenticode 签名版本：Authenticode 状态为有效（Valid），且仅在正式启用 SignPath 后发布者为 SignPath Foundation（当前 Windows Beta 安装包未签名）。",
      "资产版本、平台及最低系统版本要求（macOS 13.0 或 Windows 10.0.19041）与发布元数据一致。",
      "安装包与元数据文件来自 https://nimi.ai/download 或 https://github.com/nimiplatform/nimi/releases。",
      "文件的 SHA-256 摘要与字节大小同该 Release 随附的构建与更新元数据 JSON 完全一致。",
    ],
    privacy: {
      title: '隐私与网络行为边界',
      paragraphs: [
        '本地优先（Local-first）不等于永不联网。本地功能与本地 Runtime 会在设备上处理符合条件的任务；当你明确选择云端服务商后，请求内容与必要元数据会发送至该服务商，并受其条款约束。',
        'Realm 与账号操作会向 Nimi Realm 服务发送完成认证、账号管理、生态身份和所选同步所需的信息。网站访问统计、Cookie、日志与浏览器存储以隐私政策为准。',
      ],
    },
    system: {
      title: '系统变更与目录说明',
      paragraphs: [
        "当前公开 Beta（nimi/v0.2.4）：Windows x86_64 安装程序（Nimi-0.2.4-windows-amd64.exe）与 macOS arm64 安装包（Nimi-0.2.4-macos-arm64.pkg）均为完整产品安装程序，而非便携式 ZIP。它们会将 Desktop、Runtime、Avatar 及所需系统服务/辅助程序安装至受保护的系统位置（包括 Windows 的 Program Files）。",
        "Windows Beta 校验机制：Windows Beta 通过校验平台 Ed25519 签名元数据、完整 Windows 安装文件清单以及受保护 Program Files 目录权限建立受保护本地信任。它绝不会向 LocalMachine Root 或 TrustedPublisher 导入任何本地开发自签证书，也不要求关闭系统安全防护。",
        "用户数据分离：模型、依赖、运行环境、应用/账号数据及范围缓存均存放在用户选定的 nimi_data 文件夹下，与已安装的程序文件分离。受保护的 Runtime 将常规日志输出到标准输出，并尽力将失败事件写入系统日志（如 Windows Event Log）。",
        "历史预览与开发原型说明：早期已撤回的便携式解压包与退役的 Windows 本地开发服务原型曾使用单独路径（%ProgramFiles%\\Nimi\\Runtime、%ProgramData%\\Nimi\\Runtime\\Protected 及本地开发自签证书）。这些路径与证书仅适用于历史开发原型，绝不出现在公开版本中。",
      ],
    },
    uninstall: {
      title: '卸载与清理指引',
      paragraphs: [
        "卸载或恢复公开 Beta 时，请参照对应版本的说明与官方支持。下方开发原型的历史清理命令仅适用于那些旧构建。",
        "用户数据（nimi_data）：用户选定的 nimi_data 根目录与程序文件分离且默认保留。仅在备份所需数据并由用户明确决定后，才可单独删除其中的模型、依赖、环境、应用、账号、范围缓存或 logs/audit 目录；删除操作不可恢复。",
        "仅限历史 Windows 本地开发原型：若此前运行过早期本地开发服务原型，请使用管理员 PowerShell 停止并删除 NimiRuntime 服务，删除 %ProgramFiles%\\Nimi\\Runtime，并决定保留或删除 %ProgramData%\\Nimi\\Runtime\\Protected（含 memory.db 及修复备份/sidecar 文件）。若该原型曾导入本地开发证书，请按精确 thumbprint 从 LocalMachine Root 与 TrustedPublisher 中移除（公开 Beta 安装包不安装开发证书，无需为卸载该安装包执行此操作）。",
        "历史已撤回预览：若下载过早期已撤回的便携式 Windows Runtime 解压包，关闭运行中的 nimi.exe 进程并删除解压文件夹即可；早期源码本地 npm Kit 包可在对应项目中执行 npm uninstall 移除。",
      ],
    },
    historical: {
      title: '历史未签名版本说明',
      paragraphs: [
        "早期混装的仓库整体预览版本均已撤回。当前公开 Beta 使用明确的产品标签（如 nimi/v0.2.4）与平台签名元数据（channel=beta）声明其交付范围与资产。未进行 Authenticode 签名的 Windows Beta 二进制文件绝不会被追溯描述为已签名，也不会直接成为 RC 或 Stable 制品。",
        "Windows 文件的 Authenticode 签名状态须对单文件执行 Authenticode 验证判断，发布清单完整性与所属通道则通过版本随附的 Ed25519 签名元数据核验，均不能仅凭版本号字符串、文件名或发布日期推断。",
      ],
    },
    incident: {
      title: '吊销与安全事件响应',
      paragraphs: [
        'SignPath Foundation 或项目方可因滥用、违规或凭据泄露撤销签名授权。如发现疑似签名安全事件，Nimi 会立即停止分发、撤下受影响制品、排查发布链路，并在恢复分发前发布安全公告。',
        '请通过 GitHub Security Advisories 或 security@nimi.ai 私下报告签名或安全问题。',
      ],
    },
    license: {
      title: '开源许可证与源码边界',
      paragraphs: [
        '进入签名范围的 Nimi 自有 Windows 制品由公开仓库中采用 OSI 认证的 Apache-2.0 或 MIT 许可证的代码构建。Realm 私有实现不在该公开仓库，也不进入已签名 Windows 制品。',
        "文档与规范内容适用独立的内容许可证，不等同于二进制软件许可证。第三方组件及其许可证通过仓库的许可证材料（以及未来生产签名版本随附的 SBOM 材料）独立披露。",
      ],
    },
  },
};

export const PUBLIC_PAGE_CONTENT: Readonly<Record<LandingLocale, PublicPageCopy>> = {
  en: EN_COPY,
  zh: ZH_COPY,
};

function usePageMetadata(meta: PageMeta, locale: LandingLocale): void {
  useEffect(() => {
    const previousTitle = document.title;
    const previousLang = document.documentElement.lang;
    const targets = [
      ['meta[name="description"]', meta.description],
      ['meta[property="og:title"]', meta.title],
      ['meta[property="og:description"]', meta.description],
      ['meta[property="og:url"]', meta.canonical],
      ['meta[name="twitter:title"]', meta.title],
      ['meta[name="twitter:description"]', meta.description],
      ['link[rel="canonical"]', meta.canonical],
    ] as const;
    const previous = targets.map(([selector]) => {
      const element = document.head.querySelector<HTMLMetaElement | HTMLLinkElement>(selector);
      return {
        element,
        value: element instanceof HTMLMetaElement ? element.content : element?.getAttribute('href') ?? '',
      };
    });

    document.title = meta.title;
    document.documentElement.lang = locale;
    targets.forEach(([selector, value]) => {
      const element = document.head.querySelector<HTMLMetaElement | HTMLLinkElement>(selector);
      if (element instanceof HTMLMetaElement) element.content = value;
      else element?.setAttribute('href', value);
    });

    return () => {
      document.title = previousTitle;
      document.documentElement.lang = previousLang;
      previous.forEach(({ element, value }) => {
        if (element instanceof HTMLMetaElement) element.content = value;
        else element?.setAttribute('href', value);
      });
    };
  }, [locale, meta.canonical, meta.description, meta.title]);
}

function PageSection(props: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={props.id} className="release-section">
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}

function TextSectionContent({ section }: { section: TextSection }) {
  return (
    <>
      {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      {section.items ? (
        <ul>
          {section.items.map((item) => <li key={item}>{item}</li>)}
        </ul>
      ) : null}
    </>
  );
}

function OfficialLinks({ copy }: { copy: SharedCopy }) {
  return (
    <div className="release-link-grid">
      <a href={REPOSITORY_URL}>{copy.source}<span>{REPOSITORY_URL}</span></a>
      <a href={DOCS_URL}>{copy.docs}<span>{DOCS_URL}</span></a>
      <a href={SECURITY_ADVISORY_URL}>{copy.security}<span>{copy.securityAdvisoryDetail}</span></a>
      <a href="mailto:security@nimi.ai">security@nimi.ai<span>{copy.securityEmailDetail}</span></a>
      <Link to="/privacy">{copy.privacy}<span>nimi.ai/privacy</span></Link>
      <Link to="/code-signing">{copy.policy}<span>nimi.ai/code-signing</span></Link>
    </div>
  );
}

function PageShell(props: {
  locale: LandingLocale;
  onLocaleChange: (locale: LandingLocale) => void;
  meta: PageMeta;
  hero?: Pick<PolicyCopy, 'kicker' | 'title' | 'intro' | 'statusTitle' | 'statusBody'>;
  downloadHeader?: boolean;
  mainClassName?: string;
  children: ReactNode;
}) {
  const copy = PUBLIC_PAGE_CONTENT[props.locale].shared;
  const links = useResolvedPublicLinks(props.locale);
  usePageMetadata(props.meta, props.locale);

  return (
    <div
      className={props.downloadHeader ? 'story-site release-page-shell download-page-shell' : 'story-site release-page-shell'}
      lang={props.locale === 'zh' ? 'zh-CN' : 'en'}
      onDragStart={preventDecorativeDragStart}
    >
      <a href="#release-main" className="skip-link">{copy.skipToContent}</a>
      <PublicSiteHeader
        locale={props.locale}
        onLocaleChange={props.onLocaleChange}
        activePath={props.downloadHeader ? '/download' : '/code-signing'}
        navId={props.downloadHeader ? 'download-navigation' : 'policy-navigation'}
        className="download-header"
      />

      <main id="release-main" className={props.mainClassName ?? 'release-container release-main'}>
        {props.hero ? (
          <>
            <div className="release-hero">
              <p className="release-kicker">{props.hero.kicker}</p>
              <h1>{props.hero.title}</h1>
              <p className="release-intro">{props.hero.intro}</p>
              <aside className="release-status" aria-label={copy.currentStatus}>
                <span>{copy.currentStatus}</span>
                <strong>{props.hero.statusTitle}</strong>
                <p>{props.hero.statusBody}</p>
              </aside>
              <p className="release-reviewed">{copy.reviewed}</p>
            </div>
            <article className="release-card">{props.children}</article>
          </>
        ) : props.children}
      </main>

      <PublicSiteFooter locale={props.locale} links={links} />
    </div>
  );
}

const DESKTOP_PLATFORMS = [
  { id: 'windows', name: 'Windows', icon: Monitor, asset: NIMI_WINDOWS_ASSET },
  { id: 'macos', name: 'macOS', icon: Laptop, asset: NIMI_MACOS_ASSET },
  { id: 'linux', name: 'Linux', icon: Terminal, asset: null },
] as const;

const DOWNLOAD_ONBOARDING_STEPS: Readonly<Record<LandingLocale, {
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
    intelMacNote: 'macOS 安装包当前仅支持 Apple Silicon（M1/M2/M3/M4 芯片），暂未提供 Intel Mac 构建。',
    guideTitle: '三步完成安装与首次启动',
    steps: [
      {
        title: '01 · 下载并运行安装程序',
        body: 'macOS 双击 .pkg 按向导完成安装；Windows 运行 .exe 时若弹出 SmartScreen 提示，点击“更多信息 → 仍要运行”即可（请勿安装任何自签根证书）。',
      },
      {
        title: '02 · 在浏览器登录 Nimi 账号',
        body: '首次启动 Nimi Home 会打开系统默认浏览器完成登录授权，建立受保护的本机所有者会话。',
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
    intelMacNote: 'The macOS installer currently requires Apple silicon (M1/M2/M3/M4); Intel Macs are not supported in this Beta.',
    guideTitle: 'Install & get started in 3 steps',
    steps: [
      {
        title: '01 · Run the desktop installer',
        body: 'On macOS, open the .pkg installer; on Windows, run the .exe installer—if SmartScreen prompts, choose “More info → Run anyway” (never install a self-signed root certificate).',
      },
      {
        title: '02 · Sign in via your browser',
        body: 'On first launch, Nimi Home opens your browser to sign in to your Nimi account and bind your protected local session.',
      },
      {
        title: '03 · Configure AI & explore apps',
        body: 'Set up a local model or connect your own cloud service key inside Nimi Home, then start chatting or install catalog apps.',
      },
    ],
  },
};

export function DownloadPage() {
  const [locale, setLocale] = usePublicPageLocale();
  return <DownloadPageView locale={locale} onLocaleChange={setLocale} />;
}

export function DownloadPageContent({
  locale,
  initialPlatform,
  showWebHome = false,
}: {
  locale: LandingLocale;
  initialPlatform?: DetectedPlatform;
  showWebHome?: boolean;
}) {
  const page = PUBLIC_PAGE_CONTENT[locale].download;
  const shared = PUBLIC_PAGE_CONTENT[locale].shared;
  const onboarding = DOWNLOAD_ONBOARDING_STEPS[locale];
  const [detectedPlatform, setDetectedPlatform] = useState<DetectedPlatform>(initialPlatform ?? null);
  const { copyText: copyDownloadLinkText, status: downloadCopyStatus } = useCopyFeedback(2000);
  const copiedLink = downloadCopyStatus === 'copied';
  const copyLinkFailed = downloadCopyStatus === 'error';

  useEffect(() => {
    if (initialPlatform === undefined) {
      setDetectedPlatform(detectVisitorPlatform());
    }
  }, [initialPlatform]);

  const copyDownloadUrl = () => {
    void copyDownloadLinkText('https://nimi.ai/download');
  };

  const windowsAssetHref = `${PUBLIC_BETA_ASSET_URL}/Nimi-${PUBLIC_BETA_VERSION}-windows-amd64.exe`;
  const macosAssetHref = `${PUBLIC_BETA_ASSET_URL}/Nimi-${PUBLIC_BETA_VERSION}-macos-arm64.pkg`;
  const showWindowsHeroCta = detectedPlatform === 'windows' || detectedPlatform === null;
  const showMacosHeroCta = detectedPlatform === 'macos' || detectedPlatform === null;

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
            {showWindowsHeroCta ? (
              <a
                className="release-primary-action"
                href={windowsAssetHref}
                aria-describedby="preview-scope preview-warning"
              >
                <ArrowDownToLine size={17} aria-hidden="true" />
                <span>{page.windowsAction}</span>
              </a>
            ) : null}
            {showMacosHeroCta ? (
              <a
                className="release-primary-action"
                href={macosAssetHref}
                aria-describedby="preview-scope"
              >
                <ArrowDownToLine size={17} aria-hidden="true" />
                <span>{page.macosAction}</span>
              </a>
            ) : null}
            <a
              className="release-secondary-action"
              href={RELEASES_URL}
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
                        {asset ? <small id={`requirements-${id}`}>{page.requirements[id]}</small> : null}
                      </span>
                    </dt>
                    <dd id={asset ? undefined : `requirements-${id}`} className="download-platform-action">
                      {asset ? (
                        <a
                          id={`installer-${id}`}
                          className="download-installer"
                          href={`${PUBLIC_BETA_ASSET_URL}/${asset}`}
                          aria-labelledby={`installer-${id} download-${id}`}
                          aria-describedby={id === 'windows' ? 'requirements-windows preview-warning' : 'requirements-macos'}
                        >
                          {shared.download}
                          <ArrowDownToLine size={15} aria-hidden="true" />
                        </a>
                      ) : <span className="download-unavailable">{page.requirements[id]}</span>}
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="download-intel-note">{onboarding.intelMacNote}</p>
          </section>

          <section className="download-panel" aria-labelledby="download-resources">
            <h2 id="download-resources">{shared.docs}</h2>
            <div className="download-resource-list">
              {showWebHome ? (
                <PublicSiteLink className="download-resource-row" to={withLocaleQuery('/account/apps', locale)}>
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
                </PublicSiteLink>
              ) : null}
              <Link className="download-resource-row" to={withLocaleQuery('/code-signing', locale)}>
                <span className="download-resource-icon"><ShieldCheck size={21} aria-hidden="true" /></span>
                <span className="download-resource-copy">
                  <strong>{page.installationGuide}</strong>
                  <small>SHA-256 · Ed25519</small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
              <a className="download-resource-row" href={SECURITY_ADVISORY_URL}>
                <span className="download-resource-icon"><TriangleAlert size={21} aria-hidden="true" /></span>
                <span className="download-resource-copy">
                  <strong>{shared.security}</strong>
                  <small>{shared.securityAdvisoryDetail}</small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
              <a className="download-resource-row" href={REPOSITORY_URL}>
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

export function DownloadPageView({
  locale,
  onLocaleChange,
  initialPlatform,
}: {
  locale: LandingLocale;
  onLocaleChange: (locale: LandingLocale) => void;
  initialPlatform?: DetectedPlatform;
}) {
  const page = PUBLIC_PAGE_CONTENT[locale].download;

  return (
    <PageShell
      locale={locale}
      onLocaleChange={onLocaleChange}
      meta={page.meta}
      downloadHeader
      mainClassName="release-container download-main"
    >
      <DownloadPageContent locale={locale} initialPlatform={initialPlatform} showWebHome />
    </PageShell>
  );
}

export function CodeSigningPolicyPage() {
  const [locale, setLocale] = usePublicPageLocale();
  const page = PUBLIC_PAGE_CONTENT[locale].policy;
  const shared = PUBLIC_PAGE_CONTENT[locale].shared;

  return (
    <PageShell
      locale={locale}
      onLocaleChange={setLocale}
      meta={page.meta}
      hero={page}
    >
      <PageSection id="status" title={page.status.title}>
        <TextSectionContent section={page.status} />
      </PageSection>

      <PageSection id="planned-attribution" title={page.attributionTitle}>
        <p>{page.attributionIntro}</p>
        <p><strong>{page.attribution}</strong></p>
        <p className="release-warning">{page.attributionPending}</p>
      </PageSection>

      <PageSection id="scope" title={page.scope.title}>
        <TextSectionContent section={page.scope} />
      </PageSection>

      {[page.upstream, page.build].map((section) => (
        <PageSection key={section.title} title={section.title}>
          <TextSectionContent section={section} />
          {section === page.build ? <p><a href={REPOSITORY_URL}>{REPOSITORY_URL}</a></p> : null}
        </PageSection>
      ))}

      <PageSection id="team" title={page.team.title}>
        <TextSectionContent section={page.team} />
        <p><a href="https://github.com/snowzane">@snowzane on GitHub</a></p>
      </PageSection>

      <PageSection id="access" title={page.access.title}>
        <TextSectionContent section={page.access} />
      </PageSection>

      <PageSection id="metadata" title={page.metadata.title}>
        <TextSectionContent section={page.metadata} />
        <p className="release-warning">{page.metadataBlocker}</p>
      </PageSection>

      <PageSection id="verification" title={page.verificationTitle}>
        <p>{page.verificationIntro}</p>
        <h3>PowerShell</h3>
        <pre><code>Get-AuthenticodeSignature &lt;path&gt; | Format-List</code></pre>
        <h3>Windows SDK</h3>
        <pre><code>signtool verify /pa /all /v &lt;path&gt;</code></pre>
        <ul>
          {page.verificationChecks.map((check) => <li key={check}>{check}</li>)}
        </ul>
      </PageSection>

      <PageSection id="privacy" title={page.privacy.title}>
        <TextSectionContent section={page.privacy} />
        <p><Link to={withLocaleQuery('/privacy', locale)}>https://nimi.ai/privacy</Link></p>
      </PageSection>

      <PageSection id="system-changes" title={page.system.title}>
        <TextSectionContent section={page.system} />
      </PageSection>

      <PageSection id="uninstallation" title={page.uninstall.title}>
        {page.uninstall.paragraphs.slice(0, 2).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        {page.uninstall.paragraphs.length > 2 ? (
          <details className="release-details">
            <summary>
              {locale === 'zh'
                ? '历史本地开发原型与已撤回预览版清理说明'
                : 'Historical development-prototype & withdrawn preview cleanup'}
            </summary>
            {page.uninstall.paragraphs.slice(2).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          </details>
        ) : null}
      </PageSection>

      {[page.historical, page.incident, page.license].map((section) => (
        <PageSection key={section.title} title={section.title}>
          <TextSectionContent section={section} />
          {section === page.incident ? (
            <p>
              <a href={SECURITY_ADVISORY_URL}>GitHub Security Advisories</a>
              {' · '}
              <a href="mailto:security@nimi.ai">security@nimi.ai</a>
            </p>
          ) : null}
        </PageSection>
      ))}

      <PageSection title={page.linksTitle}>
        <OfficialLinks copy={shared} />
      </PageSection>
    </PageShell>
  );
}
