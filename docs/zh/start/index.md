<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["app-tools/package.json","app-tools/README.md"]} -->

# 让应用用上用户已有的 AI

给笔记编辑器加一个“总结”按钮。你决定把哪段文字交给模型、怎样呈现摘要、保存到哪里。用户在 Nimi Center 中选择可用的模型。编辑器原有的账号和存储可以继续使用，应用无需收集用户的服务商密钥。

## 从手头的项目开始

| 你现在有什么 | 下一步 | 怎样算成功 |
| --- | --- | --- |
| 一个新想法 | [检查环境](/zh/start/install)，再[创建桌面应用](/zh/start/create-an-app) | 输入问题，看到模型在窗口里逐步给出完整回复。 |
| 已有的应用仓库 | [先接入一个功能](/zh/build/#adopt) | 用原来的操作完成任务，结果仍能在应用里继续使用。 |
| 能回复的默认模板 | [运行 Hello Nimi 笔记](/zh/start/hello-nimi-notes) | 生成摘要，试一次中途取消，再保存完整结果，重开后仍能看到。 |
| 一个想扩展的 Nimi 应用 | [选择 AI 能力](/zh/sdk/)或[接入其他应用](/zh/runtime/integrations) | 找到所需操作、访问权限和业务要用的结果。 |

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
