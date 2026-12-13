<p align="center">
  <img src="docs/assets/nimi-logo.svg" alt="" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>让 AI 真正属于你。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文</p>

**Nimi 是运行在你电脑上的开源、本地优先的个人 AI 系统，也为开发者提供构建和分发独立应用的工具链。** 用户在 **Nimi Home** 配置一次本地模型、本地服务（如 Ollama、ComfyUI）或云端服务，即可在各个独立应用里复用；每个应用保留自己的界面、私有存储和权限边界。经用户授权，应用还可以向其他应用开放选定操作，AI 伙伴的对话也能跨应用衔接——例如在 **Nimi Home** 聊到一半切到**织羽**继续，或将确认后的任务简报交给电脑工作区应用，原聊天记录仍留在私密对话里。

[**创建第一个应用**](https://docs.nimi.ai/zh/start/create-an-app) · [**接入已有项目**](https://docs.nimi.ai/zh/build/#adopt) · [**下载 Home Beta**](https://nimi.ai/download) · [我们为什么做 Nimi](VISION.zh-CN.md)

## 已接入的开源项目

| 应用 | 可以从源码看到什么 |
| --- | --- |
| **Readest** | 桌面端提供[书库列表和书籍读取](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts)，已授权的[网页端](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts)可以访问电脑上的书库。 |
| **PDFMathTranslate** | 把上传文档、翻译、取回双语 PDF 做成[其他应用可以调用的操作](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts)，各调用方数据相互隔离。 |
| **Nimi Harness** | 作为独立工作台，既能[发现和调用已授权工具](apps/harness/src-electron/integration-tools.ts)，也能[向已授权客户端开放任务会话、进度和结果](apps/harness/src-electron/session-provider.ts)。 |
| **语核酱 Live2D Studio** | 在[独立仓库](https://github.com/nimiplatform/langcore-live2d-studio/blob/nimi/nimi.app.yaml)里维护桌面端和网页端，分别发布[桌面包、网页包和商店资料](https://github.com/nimiplatform/langcore-live2d-studio/releases)。 |

以上仓库均为工程接入示例。已发布的应用与支持平台请查看[公开应用目录](https://nimi.ai/apps)。

## 在你自己的仓库里构建

保留现有界面、账号体系和业务逻辑。在 `nimi.app.yaml` 中声明所需的 AI 槽位与访问权限，[App Shell](packages/app-shell/README.md) 提供 Nimi Center（登录、连接状态与模型选择），[TypeScript SDK](sdks/typescript/README.md) 提供当前会话的客户端。

在挂载了 `<nimi-shell>` 且声明了 `main` 文本生成槽位的应用中，下面的函数会使用用户选定的模型总结笔记：

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import { textPart } from '@nimiplatform/sdk/contracts';

export async function summarize(note: string) {
  const shell = await waitForNimiShell();
  const scope = shell.scope;
  if (!scope) throw new Error('请先登录并连接到 Nimi。');

  const model = createNimiLocalAppTextModel(scope.client.ai, { slotId: 'main' });
  const { text } = await model.generateText({
    messages: [{ role: 'user', content: [textPart(`请总结这段笔记：\n${note}`)] }],
    signal: scope.signal,
  });
  return text;
}
```

- **从零开始**　[准备开发环境](https://docs.nimi.ai/zh/start/install)，先[收到第一条回复](https://docs.nimi.ai/zh/start/create-an-app)。[Hello Nimi Notes](examples/apps/hello-nimi-app/) 展示了流式输出、取消和私有存储。
- **接入已有项目**　[在原仓库接入](https://docs.nimi.ai/zh/build/#adopt)，沿用 [Vercel AI SDK](examples/sdk/04-vercel-ai-sdk.ts)，或参考[保留独立账号的自托管网站](examples/remote-runtime-web/)。
- **与其他应用协作**　通过[集成接口](https://docs.nimi.ai/zh/runtime/integrations)发现操作、发起调用并查询结果。提供能力的应用自行管理业务数据，调用时需处于运行状态。
- **从自己的仓库发布**　[App Tools](app-tools/README.md) 通过 **GitHub Releases** 打包桌面 `.nimiapp`、Hosted Web 与 Storefront v2 资产。将发布版本提交至 [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) 审核；通过审核的静态网页版会托管在 **Hosted Web**（`https://<slug>.nimi.xyz`）。（[发布指南](https://docs.nimi.ai/zh/ship/)）

## 当前可用范围

当前公开 Beta 安装包（[`0.2.5-rc.16`](https://nimi.ai/download)）内置 **Nimi Home**、**Runtime**、用于伙伴对话的**织羽**和桌面浮窗 **Avatar**，支持 Apple Silicon Mac（macOS 26+）和 Windows x64（10.0.19041 起）；v2 桌面应用的本地开发需要 **Home `0.3.0-rc.1` 或更高版本**，在下个安装包发布前可通过源码运行 `pnpm dev:desktop` 获取。

首次使用需在浏览器登录 Nimi 账号，随后进入 Home 的「AI 能力」[准备本地模型或连接云服务](https://docs.nimi.ai/zh/desktop/local-ai)。

- **模型可复用，应用彼此隔离。** 各应用可共用同一套兼容的本地模型、云服务或自建的 Ollama、ComfyUI，并保持各自独立的设置和私有存储。选用云端模型时，仅发送该次请求所需的上下文并可能产生费用；服务商密钥不会进入应用代码。
- **计算留在你的电脑上。** 主电脑在线且网络允许直连时，已授权的网页和 Android 客户端可直连主电脑，不经云端中继。你可以在[网页版 Nimi Home](https://nimi.ai/account) 管理账号和受支持的电脑连接。

## 仓库结构

| 路径 | 职责 |
| --- | --- |
| [`runtime/`](runtime/) | 本地优先的 Go 守护进程、gRPC 服务、模型执行与集成调度 |
| [`nimi-cognition/`](nimi-cognition/) | 进程内伙伴记忆与认知引擎 |
| [`sdks/`](sdks/) | 主力 [TypeScript SDK](sdks/typescript/README.md)（`@nimiplatform/sdk`）、Vercel AI SDK 适配器与代码生成器 |
| [`packages/`](packages/) | [`@nimiplatform/app-shell`](packages/app-shell/README.md)（Nimi Center 与模型胶囊）及共享 UI 包 |
| [`kit/`](kit/) | 共享 React 19 UI 原语、功能模块与 Electron 原生桥接（`@nimiplatform/kit`） |
| [`app-tools/`](app-tools/) | CLI、Vite 插件、打包工具与 GitHub 发布工作流（`@nimiplatform/app-tools`） |
| [`apps/`](apps/) | 官方应用（Home `desktop`、`zhiyu`、`avatar`、`harness`、`utopia`、`lab`、`web` 及边缘服务） |
| [`examples/`](examples/) | 可运行的 v2 应用模板、SDK 示例与自托管网页/移动端参考实现 |
| [`proto/`](proto/) · [`docs/`](docs/) | 协议契约（`proto/runtime/v1`）与 [docs.nimi.ai](https://docs.nimi.ai/zh/) 文档源码 |

## 深入了解与参与

[系统架构](https://docs.nimi.ai/zh/platform/) · [示例](examples/) · [从源码运行](LOCAL_DEVELOPMENT.md) · [贡献指南](CONTRIBUTING.md) · [测试](TESTING.md) · [Discord](https://discord.gg/BQwHJvPn)

负责账号、共享资源与连接协调的 Realm 服务端位于公开仓库之外，未开源。本仓库各组件采用 Apache-2.0、MIT 或 CC-BY-4.0，详见[许可与例外](LICENSE)。第三方模型与素材各有自己的使用条款。

[版本与校验值](https://github.com/nimiplatform/nimi/releases) · [安全报告与验证](SECURITY.md) · [更新日志](CHANGELOG.md) · [项目治理](GOVERNANCE.md) · [发布流程](RELEASE.md)

由 **Nimi Network Limited** 维护 · [nimi.ai](https://nimi.ai)
