<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-napp-035a"],"sources":["examples/apps/hello-nimi-app/nimi.app.yaml","examples/apps/pc-app-tunnel/nimi.app.yaml","apps/zhiyu/README.md","apps/harness/README.md","apps/utopia/README.md","apps/avatar/README.md","apps/hosted-web/README.md","examples/remote-runtime-web/README.md","apps/harness/src-electron/integration-tools.ts","apps/harness/src-electron/session-provider.ts"]} -->

# 按需求找示例

从最小的可用示例开始。如果你打算自己运行，先[准备开发环境](/zh/start/install)。

| 想做什么 | 从哪里开始 | 重点看什么 |
| --- | --- | --- |
| 收到第一条回复 | [桌面模板](/zh/start/create-an-app) | 用一个 TypeScript 表单和 `main` 文本槽位接收流式回复。 |
| 保存生成结果 | [Hello Nimi 笔记教程](/zh/start/hello-nimi-notes) · [源码](https://github.com/nimiplatform/nimi/tree/main/examples/apps/hello-nimi-app) | 中途取消，手动保存完整摘要到 `notes/saved.json`，重开应用后读回。 |
| 从网页调用电脑上的后端 | [Tunnel Notes](https://github.com/nimiplatform/nimi/tree/main/examples/apps/pc-app-tunnel) | 允许的 HTTP 方法、相对路径 `fetch('/api/notes')` 和 `shell.tunnelStatus`。Vite 代理只能验证本地接口。实际跨设备连接还需注册电脑端目标并授权远程访问。 |
| 在已有账号的网站上加入 AI | [自托管网站](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) | 关联网站账号和 Nimi 身份，试试切换账号和解除关联。 |
| 查一个 SDK 调用 | [TypeScript 示例](https://github.com/nimiplatform/nimi/tree/main/examples/sdk) | 把已连接的应用客户端传给示例函数。可以先看[文本生成和流式输出](/zh/sdk/first-ai-call)。 |

## 参考更完整的产品

### 多端共用一套界面

[织羽](https://github.com/nimiplatform/nimi/tree/main/apps/zhiyu)用一套 React 界面接入桌面宿主、浏览器和 Android Capacitor 会话。可以对照不同设备上的登录、断线恢复和打开伙伴对话流程。桌面版随 Nimi 安装包提供，另外两端可参考开发实现。

### 让应用彼此调用

[Harness](https://github.com/nimiplatform/nimi/tree/main/apps/harness) 是独立的电脑工作区应用。对照它[发现已获授权的工具](https://github.com/nimiplatform/nimi/tree/main/apps/harness/src-electron/integration-tools.ts)和[向其他应用提供会话操作](https://github.com/nimiplatform/nimi/tree/main/apps/harness/src-electron/session-provider.ts)的实现，看看它怎样展示待审批事项、保留文件修改前的快照、保护任务结果。[了解集成与授权](/zh/runtime/integrations)。

### 参考开源第三方适配与生态应用

除了主仓示例外，[`github.com/nimiplatform`](https://github.com/orgs/nimiplatform/repositories) 下已开源 49 个原生与第三方适配应用仓库（完整清单见主仓 [README 生态应用索引](https://github.com/nimiplatform/nimi/blob/main/README.zh-CN.md)，公开目录见 [nimi.ai/apps](https://nimi.ai/apps)）。适合按场景直接读代码参考：

- **[Readest](https://github.com/nimiplatform/readest)**：电子书阅读器，桌面端通过 [`library-provider.ts`](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) 开放本机书库，授权网页端通过 [`library-integration.ts`](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts) 跨端直读。
- **[PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate)**：科学论文双语 PDF 翻译，通过 [`document-provider.ts`](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) 向其他授权应用开放文档翻译操作，并按 `consumerRef` 隔离调用方数据。
- **[语核酱 Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio)**：独立仓库维护 [`schema_version: 2` 清单](https://github.com/nimiplatform/langcore-live2d-studio/blob/nimi/nimi.app.yaml)，并通过 [GitHub Releases](https://github.com/nimiplatform/langcore-live2d-studio/releases) 同时交付桌面包、Hosted Web 与 Storefront 资产。
- **[Overtone](https://github.com/nimiplatform/nimiapp-overtone)**：本地优先的多模态音乐创作工坊，演示音乐生成、人声分轨、自动扒谱（MIDI）与参考录音换声组合。

### 参考专项功能

- [Avatar](https://github.com/nimiplatform/nimi/tree/main/apps/avatar) 随 Nimi 安装包提供，在桌面浮窗中用 Live2D 或 VRM 呈现当前伙伴。[了解渲染方式](/zh/avatar/)。
- [NimiUtopia](https://github.com/nimiplatform/nimi/tree/main/apps/utopia) 是展现伙伴日常生活的独立中文应用，可以参考如何为风物预览单独配置文本模型。
- [Nimi Lab](/zh/start/use-nimi-lab) 只在主仓开发环境中使用，适合在同一套 Runtime 上对比图片、音频、视频和多个模型槽位的表现。
- [Hosted Web](https://github.com/nimiplatform/nimi/tree/main/apps/hosted-web) 负责提供已审核的发布包、注入 App Shell 并隔离预览。要部署自己的站点，请先看[网页端发布指南](/zh/ship/web-and-mobile)。

## Source Basis

- [`examples/apps/hello-nimi-app/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)
- [`examples/apps/pc-app-tunnel/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/pc-app-tunnel/nimi.app.yaml)
- [`apps/lab/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/README.md)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`apps/harness/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/README.md)
- [`apps/utopia/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/utopia/README.md)
- [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)
- [`apps/hosted-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/hosted-web/README.md)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)
- [`apps/harness/src-electron/integration-tools.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts)
- [`apps/harness/src-electron/session-provider.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts)
