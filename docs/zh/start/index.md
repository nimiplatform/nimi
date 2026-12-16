<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["app-tools/package.json","app-tools/README.md"]} -->

# 让应用用上用户已有的 AI

给笔记编辑器加一个“总结”按钮。你决定把哪段文字交给模型、怎样呈现摘要、保存到哪里。用户在 Nimi Center 中选择可用的模型。编辑器原有的账号和存储可以继续使用，应用无需收集用户的服务商密钥。

## 从你当前所处的阶段开始

新建或适配 Nimi 应用时，推荐直接通过日常使用的 AI Coding Agent 配合[用 AI 开发或适配 Nimi 应用](/zh/start/develop-with-ai)推进；同时所有底层契约与手工步骤都在本文档中完整开放。

| 你当前的状态 | 推荐 AI 提示词入口 | 手工文档路径 | 怎样算成功 |
| --- | --- | --- | --- |
| **有一个新想法** | [从零创建新应用](/zh/start/develop-with-ai#create) | [检查环境](/zh/start/install)并[创建桌面应用](/zh/start/create-an-app) | 输入问题，看到模型在窗口里逐步给出完整回复。 |
| **已有现成软件/开源项目** | [只读评估可行性](/zh/start/develop-with-ai#audit) → [适配接入](/zh/start/develop-with-ai#adapt) | [先接入一个功能](/zh/build/#adopt) | 保留原有产品体验，用原来的操作完成任务并得到可用结果。 |
| **已有可运行的模板** | [扩展功能与协作](/zh/start/develop-with-ai#iterate) | [运行 Hello Nimi 笔记](/zh/start/hello-nimi-notes) | 生成摘要，试一次中途取消，再保存完整结果，重开后仍能读回。 |
| **已有 Nimi 应用需扩展、排障或发布** | [加功能](/zh/start/develop-with-ai#iterate) · [排障](/zh/start/develop-with-ai#troubleshoot) · [发布](/zh/start/develop-with-ai#ship) | [SDK](/zh/sdk/) · [应用协作](/zh/runtime/integrations) · [发布](/zh/ship/) | 核对声明的能力与权限，在真实用户路径上端到端验证通过。 |

第一次做桌面应用，建议从 **`managed-web`** 开始。Nimi 在桌面沙箱窗口中运行你的前端。可用原生 TypeScript，也可以沿用熟悉的前端框架，无需编译 Nimi 主仓或自己维护 Electron 主进程。

## 用户会在哪里打开应用？

在 `nimi.app.yaml` 的 `carriers` 中声明应用要运行的环境，可以同时选几种。

- **桌面端**。只有静态前端，选 `managed-web`。需要自带 Electron 宿主、原生模块或本地辅助进程，选 `native`。[比较桌面安装包](/zh/ship/desktop)。
- **浏览器**。加入 `web`，就可以在浏览器里调试同一项目。[接入网页端](/zh/start/connect-web-app)后，可选 Hosted Web 或自有 HTTPS 站点。
- **Android**。为[已有的 Capacitor 应用](/zh/start/connect-android-app)接入 `mobile`，继续使用自己的构建与签名流程。

网页端和 Android 调用 Nimi AI 时要经授权直连用户的主电脑。如果网页本身有无需连接就能体验的功能，可以先让访客试用，等需要 AI 时再引导登录。

[比较四种运行环境](/zh/build/#carriers) · [排查首次运行问题](/zh/start/troubleshooting) · [准备发布](/zh/ship/)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
