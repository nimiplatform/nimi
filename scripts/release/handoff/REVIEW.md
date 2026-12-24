# 如何复核本次交接

以同一份快照的 `INDEX.md` 为起点，核对 `snapshot.json` 的生成时间、主仓提交、产品提交、目录修订、所选域与警告。未刷新的域回到 `inheritedDomains` 指定的快照查证。历史截图、测试和站点状态仅适用于当时的版本与环境。

- `VERIFIED` 只覆盖记录中的动作。签名、完整安装包、App 启动、登录后任务应分别复核。
- `PENDING` 表示缺少候选或尚待核查。遇到冲突、无法验证或被阻止时按 `BLOCKED` 处理。缺少实测记录的操作保持 `NOT-VERIFIED`。
- 离线快照里的空目录与空安装包列表表示未采集。不能据此判断下架、无可用安装包或推荐旧版。

## 发行与下载

1. 对照 `product/home.json` 的目标、通道及逐平台签名清单，核实对应 `nimi/vX.Y.Z` 的 [GitHub Release](https://github.com/nimiplatform/nimi/releases)、Git 提交和资产可获取性。分别记录系统下限与自动更新的最低来源版本。`product/release-notes.md` 来自主仓工作区。对已发布版本，按对应 GitHub Release 核对升级与数据保护说明，不能把工作区草稿当成已发布文案。
2. 检查 `inventory.status`。只有用实际安装包完成校验后，才从 `inventory.installers` 读取安装包摘要、平台和捆绑 App。系统签名与公证另验。macOS 可用 `shasum -a 256`、`pkgutil --check-signature`，Windows 可用 `Get-FileHash -Algorithm SHA256`、`Get-AuthenticodeSignature`，分别传入下载文件的路径。
3. 逐一复查 [公开下载页](https://nimi.ai/download)、账号下载入口和 [官方 Docs](https://docs.nimi.ai/) 的双语版本、地址、系统要求、风险提示与升级描述。账号的仓内快照、Creative 的静态页面、公开目录和更新网关独立刷新。发现冲突时保留各自的 URL、版本与时间，交给对应的维护方。

## 工具链与实际体验

- 根据 `developer/manifest.json` 分开判断 npm 发布核对、脚手架测试和工作区资料来源。核对文档命令、锁文件和目标系统。CLI 构建通过不能证明登录、推理或打包发行成功。
- 根据 `ecosystem/apps.json` 和 `ecosystem/app-index.json` 区分目录记录、PC 目标、Web 入口、实际下发的 Shell 与匿名交互。仅复用与 App 和 Shell 版本匹配的观测。登录弹窗、访客样例、连接主电脑与真实任务分别记录。声明 Integration 不能证明跨应用操作已完成。
- `ecosystem/other-projects.json` 只列主仓中有清单、未按 App ID 匹配本次目录的项目与示例。源码路径相对主仓根目录。未匹配不代表已下架，也不代表仓外没有其他项目。
- 复核 `changes.json` 的变更主题和撤回候选，核实相关页面、搜索、分享链接与缓存。上线与回滚按对应仓库的发行流程执行。交接本身不授予生产操作权限。
- 人工验收记录应注明时间、语言、系统、版本、实际完成的任务及限制。移除个人内容、设备标识、令牌与本机路径。截图须说明可复用范围。
