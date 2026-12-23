# 工程复核记录 · 2026-12-23 UTC · Nimi 0.4.0 Beta

这是一次有时间边界的复核。新快照若有不同版本、来源或声明，请用对应的新记录，不能把本页当常量。VERIFIED 只覆盖列出的动作。PENDING 等待版本、批准或部署。NOT-VERIFIED 缺少该操作的证据。BLOCKED 已遇阻断条件。后两项均不用于对用户承诺成功。

## 产品、安装与网站

- **VERIFIED** [GitHub 产品发行页](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.4.0)、Git 标签、网关两份 v2 清单与两份真实安装包一致。公开通道是 Beta。签名时间窗从 2026-12-23 03:07 UTC 至 2027-01-22 03:07 UTC。两个 stable 请求都返回 404 UPDATE_RELEASE_NOT_FOUND，不能宣称 stable，也不能断言某个 stable 日期。
- 两份产物源自 f13a550cffad21ba5a9407235f474bec1ebc8229。工程 main 采集时为 2242da90f42b43292dbc4f820b346c86105bcc00。其后差异包含 Hosted Shell 发布工作流、开发探测与构建清理等，不能作为安装器的新功能。源码、Release、网关、网站、目录、App 和文档不是同一天然版本。
- [Mac 构建](https://github.com/nimiplatform/nimi/actions/runs/51060978748)、[Windows 构建](https://github.com/nimiplatform/nimi/actions/runs/51060978864)、[更新元数据](https://github.com/nimiplatform/nimi/actions/runs/51234361101)、[产品发布](https://github.com/nimiplatform/nimi/actions/runs/51240447234)、[网关部署](https://github.com/nimiplatform/nimi/actions/runs/51241618251)、[应用发布批次](https://github.com/nimiplatform/nimi/actions/runs/51242929254) 均观察到成功。GitHub 匿名 Release API 曾返回限流，未据此判断发布失败。两个下载地址的首 64 字节范围 GET 均为 206。整包哈希来自对应 CI 产物，未二次完整下载公网副本。

| 目标 | 真实字节数与系统信任 | SHA-256 |
| --- | --- | --- |
| [macOS arm64 PKG](https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.4.0/Nimi-0.4.0-macos-arm64.pkg) | 389205205，pkgutil 检查为 Developer ID Installer 签名、Apple 公证可信 | `2074e1cb16d9056513f51bc30f91bc6888945b6a29f38644cadfa8a202197eda` |
| [Windows x64 EXE](https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.4.0/Nimi-0.4.0-windows-amd64.exe) | 239654438，发行说明标注未签名，文件 PE 证书表偏移和长度均为零 | `49c05dbc11dc719b20eb5a4727874a3d6ffd089c061fe789796c50c0e4630197` |

```sh
shasum -a 256 Nimi-0.4.0-macos-arm64.pkg
pkgutil --check-signature Nimi-0.4.0-macos-arm64.pkg
```

```powershell
Get-FileHash -Algorithm SHA256 .\Nimi-0.4.0-windows-amd64.exe
Get-AuthenticodeSignature .\Nimi-0.4.0-windows-amd64.exe
```

升级必须使用完整包。minimumProductVersion 是产品自更新的兼容门槛，本轮为 0.4.0。不要将其误解为首次安装需要旧版本。发行说明见 scripts/release/PRODUCT-RELEASE-NOTES.md。独立运行现有清单生成器读取两端安装器，均无捆绑 App。

- **PENDING** 实测 https://nimi.ai/download 的 Mac 和 Windows 操作还指向 0.3.0。config/published-installers.json 也是旧快照，含 nimi.avatar 和 nimi.zhiyu。新站和旧站均需切换正确的成对清单，移除捆绑话术，更新安全提示。此次未修改、刷新生产或合并上游清单。旧版可下载与继续推荐是两回事。
- **PENDING** https://docs.nimi.ai/start/install 所见仍为 Home 0.2.4，建项页仍为 App Tools 0.14.0。两种语言的 agent、start/develop-with-ai 和 llms.txt 均曾返回 404。本地 Docs 和 README 的 0.3.0、0.17.0、0.26.0、适配器 0.10.0 不能再作为本次安装组合。原稿保留，独立站修订发行版本与下载落点。工程对照原件放在 upstream，README 与 Vision 根副本只调整相对链接，其他原文包括旧版本提示未改。另见 facts/docs.json。
- **VERIFIED** 工程端 12 项 Docs 源测试、39 项网关测试、14 项首次使用与离线相关 Desktop 测试、7 项交接测试通过。VitePress 独立包通过类型检查、引用检查、构建和路径检查。在独立预览实测两种语言的提示词复制反馈、语言切换、本地搜索及 5 个 AI 入口。主仓 Docs 未部署。最终生产路由、移动端排版和读屏验收未做。
- **NOT-VERIFIED** 本次未重装真实 Home、绑定私人账号、操作主电脑、迁移真实用户数据、做跨设备或收费模型验收。没有从 CI 成功推导两端升级成功。请由发行方使用干净账号、批准数据和同一摘要的安装器复查。

## Web 访客与上架

本轮以匿名浏览器进入实际 Hosted Web 地址。检查页面可见操作、对话框和屏幕内容，并与公开 v2 目录、细节及实际下发的 bootstrap 对照。观测在 04:09–04:25 UTC 进行。期间有多次目录切换。具体 Web 版本和分项结果见 INDEX.md 和 facts/app-index.json。旧 technical.access_mode 可以描述 PC 资料对应的另一批版本，不能压过实际 Web 发布。目录可展示不等于用户已连接成功。

| 实测版本 | 未登录即可做的事 | 观察到的界限 |
| --- | --- | --- |
| [DeerFlow 2.3.1](https://deer-flow.nimi.xyz/) | 点开公开研究样例，阅读只读研究结论、生成文档示意和出处 | 点“打开个人项目”出现 Nimi Center，要求登录和连接 PC。2.3.0 的登录门槛曾不同 |
| [Prompt Optimizer 2.18.3](https://prompt-optimizer.nimi.xyz/) | 输入示例提示词，确认刷新后仍显示输入内容 | 选择模型时无可选模型，打开 Nimi Center 明示需要登录并连接电脑。未测长期持久性或同步 |
| [Screenshot to Code 0.1.2](https://screenshot-to-code.nimi.xyz/) | 点“体验示例”，切换陶艺预约页的手机预览，查看 HTML 源码 | 未上传文件、调用 AI、保存项目或验证导出。不能承诺访客能完成这些步骤 |
| [Next AI Draw.io 0.4.24](https://next-ai-draw-io.nimi.xyz/) | **BLOCKED** 在打开工作区后停滞，重新加载出现 Shell timeout，未到登录框 | 同时记录到 React #418 和统计脚本 CSP 报告，未证实因果。请用同版重新验证登录前挂载和实际编辑。不要将该失败扩大到 PC 版 |
| 其他带有效匹配记录的入口 | 实际看到 Nimi 登录对话框和按钮 | 页面底层有编辑器、按钮、预览或登录前闪现内容不证明可交互。登录后均 NOT-VERIFIED |

不需要把桌面程序装在访问浏览器的设备上。未用账号访问同一站点，未读取私人项目，未卸载主机软件。该结论限于未登录、未接入 Runtime 的浏览器。带 pc-app-tunnel 的七个入口为 Data Formulator、DeepTutor、MoneyPrinterTurbo、Open Notebook、OpenMontage、Presenton、SillyTavern。除主 PC 在线外，还需要对应的本机服务、受准路由和 Home 确认。direct 只表示直连方式，不能由此推出免账号或主电脑离线时 AI 仍可用。

- DeepTutor 的 storefront_only 与 Web 入口并存，未获得 PC 技术资料。五个本轮未见 Web 入口的项目为 Meetily、NextChat、OpenWhispr、Toonflow、VoiceStudio。不同版本不能代填。部分上游项目未列 author，来源以 repository、upstream 与发布者为准。
- 声明 Integration 提供与消费的例子有 DeerFlow、AI Pose Gallery、Jev Search、Jev Ultrafast、NextChat、NoteGen、Paperless AI。MoneyPrinterTurbo 声明提供方。没有验证任意两者间的完整互调、文件交付或 MCP 任务。未给出全连接图。
- 目录之外的 README 项目列表只用作参考。有显式源链接的余项见 facts/other-projects.json。独立织羽和新 Avatar 的发行状态按产品说明处理。不能把“当前无目录匹配”直接写成“已被下架”或“仅有私有源码”。
- review 下的两张 PNG 用于核对 DeerFlow 公开样例与登录界限，仅用于交接审阅。已有设计素材和旧应用预览不代表本版 Home 截图。尚缺两端经净化的 0.4.0 官方截图。建议按中英文分别采集首次选择存储、浏览器登录返回、首页、AI 能力与云服务、应用安装、伙伴交接、连接与接入、设置及故障恢复。记录版本、平台、语言、授权主体和可复用范围，移除用户资料、文件路径、设备 ID、密钥和回调参数。

## 历史可见性与退役路径

GitHub 的 [0.2.4](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.2.4) 与 [0.3.0](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.3.0) 页面仍可读，分别显示对应发行标题。仅说明历史页可访问，未验证旧包下载，更不能恢复 v1 自动更新。0.3.0→0.4.0 路径遵照本轮原始说明。

公开 registry 的 releaseHistory 单列正式版本和 deprecated 标注。旧站的 App Tools 0.14.0、SDK 0.22.2、Kit 0.22.1、Vercel 适配器 0.6.2 已标记 v1 退役。对应升级下限依次是 0.17.0、0.26.0、0.26.0、0.10.0。这些是退役说明里的最低迁移建议。上一轮 0.17.0 / 0.26.0 / 0.10.0 仍有对应发布记录，未见同样退役标注。本轮新项目和升级实测版本见 toolchain.json。
