<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/lib/app-manifest-v2.mjs","app-tools/lib/app-ast-checks.mjs","app-tools/README.md","app-tools/skills/nimi-app-lifecycle/references/adapt.md"]} -->

# 给已有应用接入 Nimi

先选一个用户看得见的结果。假如你在做字幕编辑器，可以让用户用自己的语音模型转写录音，再把带时间信息的字幕放回原有时间线。由 Nimi 负责连接模型，编辑器仍负责账号、项目存储、撤销和导出。

::: tip 推荐做法：先让 AI Coding Agent 帮你评估或适配仓库
你无需从头手工拼写 `nimi.app.yaml`、载体配置和 App Shell 注入。直接把[只读可行性评估提示词](/zh/start/develop-with-ai#audit)（无需装包、无需先装 Nimi Home）或[适配已有项目提示词](/zh/start/develop-with-ai#adapt)发给你的 AI Coding Agent，再对照下方技术契约审阅或手工微调即可。
:::

## 按现有项目形态选择路径

| 现有项目形态 | 推荐接入路径 |
| --- | --- |
| Vite / React / Vue / 原生 Web 前端 | 按[下文步骤](#adopt)接入为 `managed-web`（桌面）或 `web`（Hosted Web） |
| 已有 Electron 桌面应用 | 接入为 `native` 载体（保留 `src-electron/` 宿主 + `@nimiplatform/app-shell/runtime`） |
| 已有独立账号体系的自托管网站 | 保留自有域名和账号，通过 [Web 远程接入](/zh/start/connect-web-app) 与 [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) 直连用户 PC |
| 带本机 HTTP/WebSocket 后端的桌面应用 | 声明 `remote.tunnel`（`pc-app-tunnel`）白名单路由，参见 [Web 远程接入](/zh/start/connect-web-app#local) 与 [`examples/apps/pc-app-tunnel/`](https://github.com/nimiplatform/nimi/tree/main/examples/apps/pc-app-tunnel) |
| 已有 Android 12+ Capacitor 8 应用 | 通过 `@nimiplatform/app-shell/mobile` 接入，详见[接入 Android 应用](/zh/start/connect-android-app) |
| 已有 Vercel AI SDK 7 工作流 | 保留 `generateText` / `streamText`，接入 [`@nimiplatform/sdk-adapter-vercel-ai`](/zh/sdk/adapters) |

## 接入已有仓库 {#adopt}

新项目可以直接[运行默认模板](/zh/start/create-an-app)。已经用 App Tools 初始化过的项目，请跳到[同步托管文件](#sync)。

### 保留什么 vs. 改什么

- **保留**：原有 UI 框架、业务状态、网站账号体系、文件格式、导出逻辑及既有非 AI 后端。
- **改动**：移除硬编码的模型服务商 API Key、Base URL 与直连大模型 HTTP 请求；在 `nimi.app.yaml` 中声明 `ai_slots`，挂载 `<nimi-shell>`，改经 `shell.scope.client` 发起推理。

### 选定一项要保留的操作

动手前先在原项目里做一遍，留一份样例输入，记下预期结果。比如编辑器需要时间戳，就要核实所选模型和[转写能力](/zh/reference/capabilities)能否提供。只有文字稿，字幕仍无法落到正确的位置。

### 准备项目

1. 按现有产品选择[运行环境](#carriers)，在应用项目里安装[配套依赖](/zh/start/install#packages)。引入 `@nimiplatform/sdk` 和 `@nimiplatform/app-shell`。自带 Electron 宿主时加上 `@nimiplatform/kit`。把 `@nimiplatform/app-tools` 和 `@nimiplatform/nimi-coding` 加入开发依赖（App Tools 在 `init` 与 `sync` 时自动调用 `@nimiplatform/nimi-coding` 维护本地指南，第三方应用开发者无需学习 Nimi 内部治理命令）。
2. 在 `package.json` 中填写版本号，准备开发、构建和测试脚本。清单中的构建和测试命令应直接运行应用自身的工具，避免递归调用对应的 `nimi-app` 包装命令。下例同时支持桌面和 Web，需在 `scripts` 中配置 `dev:web-renderer` 启动前端，例如 `"dev:web-renderer": "vite"`。
3. 在 `nimi.app.yaml` 中编写最小 [v2 清单](/zh/reference/manifest)，并在根目录补充面向用户的 [`NIMI_APP.md`](/zh/ship/)：

```yaml
schema_version: 2
app_id: com.example.subtitle-editor
profile: standalone
manifest_role: submitted-input
carriers: [managed-web, web]
locales:
  en:
    display_name: Subtitle Editor
    summary: Transcribe recordings and edit timed captions locally or via cloud models.
  zh:
    display_name: 字幕编辑器
    summary: 使用本地或云端模型转写录音并编辑时间轴字幕。
surface_tone: auto
app_access: [runtime.consume]
ai_slots:
  - slot_id: transcribe
    capability_contract: audio.transcribe
    label: Speech Transcription
    required: true
storage_policy:
  kind: nimi-mediated-default
build:
  output_dir: dist/renderer
  build_command: pnpm run build
  test_command: pnpm run test
local_development:
  electron:
    renderer_origin: http://127.0.0.1:5173
  web:
    command: pnpm run dev:web-renderer
```

4. 先预览 App Tools 将要管理的文件与依赖，确认无误后正式接入：

```bash
pnpm exec nimi-app init --adopt --dry-run --json
pnpm exec nimi-app init --adopt
pnpm install
pnpm exec nimi-app sync
pnpm exec nimi-app check
```

::: details 通过 JSON 清单文件接入（`--input`）
如果自动化脚本准备了包含 `{ "manifest": { ... } }` 的 JSON 文件而非先在磁盘写好 `nimi.app.yaml`，在预览与正式接入两条命令中都加上 `--input <json-path>` 即可。
:::

接入后，App Tools 会写入 `.agents/skills/nimi-app-lifecycle/`、`AGENTS.md` 中的托管段和适用的发布工作流。原有产品代码、宿主和许可证会保留，也不会新建脚手架锁文件。

### 把调用接到原来的操作上

在页面中挂载一次 [App Shell](/zh/build/app-shell)。使用 Vite 的前端还需注册 `nimiAppVitePlugin()`。由用户在 Nimi Center 为声明的槽位选模型。会话连接成功后，从 `shell.scope.client` 取得客户端，在用户原本操作的位置调用 [SDK](/zh/sdk/)。

用刚才的样例再做一遍。在编辑器里检查结果是否可用，试着保存、重开和导出，再试一次中途取消。调用失败时，用户原有的工作应保持完好。

## 选择运行环境 {#carriers}

在 `nimi.app.yaml` 的 `carriers` 下声明一种或多种运行环境。

| 载体 | Shell 注入 / 入口方式 | 适用场景 | 构建 / 打包产物 |
| --- | --- | --- | --- |
| **`managed-web`** *（默认）* | 开发期由 `nimiAppVitePlugin()` 注入，发布期由桌面宿主注入；应用代码只导入 `@nimiplatform/app-shell` | 绝大多数无需 Electron 主进程代码或自定义原生二进制的桌面应用 | `--target desktop-universal`（通用 `.nimiapp`） |
| **`native`** | 应用自带 `src-electron/` 宿主，渲染进程导入 `@nimiplatform/app-shell/runtime` | 需要本地文件系统、后台 `utilityProcess`、Node 原生模块或自定义二进制的桌面应用 | `--target macos-aarch64` / `windows-x86_64`（分平台 `.nimiapp`） |
| **`web`** | 开发期由 `nimiAppVitePlugin()` 注入，Hosted Web 发布期由边缘 `HTMLRewriter` 注入；自托管外部站点可直接打包 `@nimiplatform/app-shell/runtime` | 通过浏览器直连主 PC Runtime，可选配合 `pc-app-tunnel` DC2 暴露本机 `/api/*` | `vite build --mode web-release` 或静态 HTTPS 部署 |
| **`mobile`** | `@nimiplatform/app-shell/mobile`（`createMobileNimiAppSession`）与 Capacitor `NimiAppAccess` 插件 | 现有 Android 12+ Capacitor 应用接入用户主 PC Runtime | 由应用自行负责 Gradle / APK 构建发布 |

## 继续开发

- 让用户[选择模型](/zh/build/app-shell)、[保存结果](/zh/build/storage-and-access)或[使用已有的集成](/zh/runtime/integrations)。需要现成的 React 组件时再引入 [Kit](/zh/build/kit-ui)。
- 让同一套界面支持[浏览器](/zh/start/connect-web-app)或 [Android](/zh/start/connect-android-app)。真机接入还需对应的登录和授权流程。
- 查找[参考项目](/zh/build/reference-apps)，或为用户[准备第一个发布版本](/zh/ship/)。

## 同步托管文件 {#sync}

升级 App Tools、修改运行环境或为 Hosted Web 增加 `public_slug` 时，先预览再同步。

```bash
pnpm exec nimi-app sync --dry-run --json
pnpm exec nimi-app sync
pnpm install
pnpm exec nimi-app check
```

`sync` 会刷新工作流和指南、补齐缺失的依赖声明。你选择的 Nimi 包版本范围、业务代码、许可证、用户介绍和清单中的作者信息都会保留。

## 升级旧版项目 {#upgrade}

早期基于 `app-tools 0.14.x` / `0.16.x` 与 Kit `0.22.x` / `0.24.x` 构建的应用需迁移到 `schema_version: 2` 和 `@nimiplatform/app-shell`，`nimi-app check` 会拦截残留的旧版写法。完整的已退役字段、配置文件及 Kit/SDK 替代对照表见[App 清单参考中的 v1 迁移说明](/zh/reference/manifest#v1-migration)。

## Source Basis

- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/skills/nimi-app-lifecycle/references/adapt.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/adapt.md)
