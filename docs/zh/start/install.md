<!-- nimi-docs: {"authority":["rule.nimi.platform.governance-release.p-gov-026-positioning","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/package.json","packages/app-shell/package.json","config/published-installers.json","sdks/typescript/package.json","kit/package.json","sdks/typescript/adapters/vercel-ai/package.json","app-tools/scripts/dev-shell.mjs","apps/desktop/src-electron/local-development-plan.ts"]} -->

# 准备开发环境

独立应用可以在自己的仓库里开发。要在桌面端收到第一条真实回复，先确认 Nimi Home 版本，再准备一个能生成文本的模型和前端工具。

## 先看 Nimi Home 版本

**桌面端调试 `schema_version: 2` 应用需要 Nimi Home `0.3.0-rc.1` 或更高版本。** 当前公开 Beta **`0.3.0`**（可从[下载页](https://nimi.ai/download)直接安装）已满足这条开发路径；如果电脑上仍停留在更早的 Beta 版本，升级安装包并重启 Home 即可。仅在调试未发布宿主或参与主仓源码开发时，才需按[源码运行指南](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)启动 `pnpm dev:desktop`。

桌面安装包支持 Apple Silicon Mac（macOS 26.0 及以上）和 Windows x64（系统版本 10.0.19041 及以上）。

1. 打开 Nimi Home，在系统浏览器登录 Nimi 账号，授权后返回 Home。
2. 在 **AI 能力** 或 **云端服务** 中[准备文本模型](/zh/desktop/local-ai)。选择本地推理时，确认引擎和模型文件已就绪；若要复用本机/局域网服务（如 Ollama 或 ComfyUI）或云端服务商，配置并测试[外部执行器或云端连接器](/zh/runtime/connectors-and-providers)。选择外部或云端服务时，你发送的文本会交给对应服务并可能产生费用。
3. 打开 **设置 → 开发者模式**，保持 Home 运行。之后执行 `pnpm dev` 时，Home 会注册并启动本地项目。

在 Home 里准备好模型后，还可以在应用内打开 Nimi Center，为不同功能选择相应的模型。

## 检查 Node.js 和 pnpm

```bash
node --version
pnpm --version
```

Node.js 需满足 `>=24.24.0 <25.0.0`，pnpm 使用 `10.34.9`。只有[接入 Android](/zh/start/connect-android-app) 时还需 JDK 21 和 Android SDK（Android 12+，API 31）。

准备好后，可以[创建一个新应用](/zh/start/create-an-app)，也可以[接入已有项目](/zh/build/#adopt)。

## 已有项目如何核对依赖 {#packages}

新建项目时，App Tools 会写入配套的依赖范围。已有项目可在根目录运行 `pnpm list --depth 0`，与本教程使用的版本对照。

| 包名 | 版本 |
| --- | --- |
| `@nimiplatform/app-tools` | `0.17.0` |
| `@nimiplatform/app-shell`, `@nimiplatform/sdk` | `0.26.0` |
| `@nimiplatform/nimi-coding` | `0.7.1` |
| `@nimiplatform/kit` | `0.26.0` |
| `@nimiplatform/sdk-adapter-vercel-ai` | `0.10.0` |

初始化与检查需要本项目的开发依赖 Nimi Coding。自带 Electron 宿主或选用 Kit 界面组件时再引入 Kit。Vercel 适配器按需安装，适用于 AI SDK 7。

把 `pnpm-lock.yaml` 提交到仓库。调整依赖版本后，执行 `pnpm install` 和 `pnpm exec nimi-app check`。如果旧模板生成了 v1 清单，先[升级项目](/zh/build/#upgrade)。如需在独立项目中测试未发布的本地 `.tgz` 包归档，见 [CLI 参考 — 测试本地包归档](/zh/reference/cli#local-archives)。

[排查环境问题](/zh/start/troubleshooting)

## Source Basis

- [`config/published-installers.json`](https://github.com/nimiplatform/nimi/blob/main/config/published-installers.json)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`packages/app-shell/package.json`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/package.json)
- [`sdks/typescript/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/package.json)
- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`sdks/typescript/adapters/vercel-ai/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)
- [`.nimi/spec/platform/governance-release.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/governance-release.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
- [`apps/desktop/src-electron/local-development-plan.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src-electron/local-development-plan.ts)
