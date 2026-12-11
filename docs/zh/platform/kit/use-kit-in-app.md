<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.remote-app-session","rule.nimi.platform.ui-design-system.android-app-session"],"sources":["kit/package.json","packages/app-shell/src/core/app-session.ts","packages/app-shell/src/core/web.ts","packages/app-shell/src/mobile.ts","packages/app-shell/android"]} -->

# 在 App 中使用 Kit

当应用需要接入 Nimi 标准 UI、用户认证界面、Shell 宿主集成胶水、遥测能力、AI 配置面板或可复用的业务功能界面时，推荐使用 `@nimiplatform/kit`。

应用代码应始终通过 `kit/package.json` 中声明的公开子路径导入 Kit；切勿直接导入内部源码路径（如 `kit/**/src`），也不要在本地重复实现 Kit 已成熟支持的公共能力。

## 安装与依赖

原生 App 的脚手架为 Electron 宿主预置了 Kit。若要为已有项目引入 Kit，请选择与 SDK 匹配的版本。

请[按环境准备选择公开包或完整源码归档](/zh/start/install)，并保留所选组合与 lockfile。

Kit 核心基于 React 19 构建。`react-dom`、`react-i18next` 与 `electron` 作为可选 Peer Dependencies，仅在引入特定子路径时按需安装。

## 公开导入子路径速查

| 业务诉求 | 推荐导入路径 |
| --- | --- |
| 共享 UI 原语、主题方案、无障碍支持、动画动效 | `@nimiplatform/kit/ui`、`@nimiplatform/kit/ui/a11y`、`@nimiplatform/kit/ui/motion` 及指定的主题 CSS 文件 |
| Runtime 账户登录与用户认证交互组件 | `@nimiplatform/kit/auth` |
| 宿主无关的纯逻辑与辅助工具函数 | `@nimiplatform/kit/core/...` 公开子路径 |
| 标准 Shell 渲染层桥接与引导模块 | `@nimiplatform/kit/shell/renderer/bridge`、`@nimiplatform/kit/shell/renderer/bootstrap` |
| Electron 宿主进程桥接 | `@nimiplatform/kit/shell/electron/main`、`@nimiplatform/kit/shell/electron/preload` |
| 遥测上报与 React 错误边界 (Error Boundary) | `@nimiplatform/kit/telemetry`、`@nimiplatform/kit/telemetry/error-boundary` |
| Agent Center、聊天、数字人、模型配置、媒体与多模态生成组件 | `@nimiplatform/kit/features/...` 对应功能子路径 |

Kit 不对外暴露通配符 (Wildcard) 导出，完整的可用子路径请以 `kit/package.json` 中的 `exports` 配置为准。

## 引入 UI 组件与主题

在 React 组件中直接引入和使用标准 UI 原语：

```ts
import { Button, IconButton, Dialog, cn } from '@nimiplatform/kit/ui';
import { VISUALLY_HIDDEN_CLASS_NAME, VISUALLY_HIDDEN_STYLE } from '@nimiplatform/kit/ui/a11y';
import { usePrefersReducedMotion } from '@nimiplatform/kit/ui/motion';
```

在应用入口样式表中引入主题：

```css
@import '@nimiplatform/kit/ui/styles.css';
@import '@nimiplatform/kit/ui/themes/light.css';
@import '@nimiplatform/kit/ui/themes/nimi-accent.css';
```

通常引入一个基础底色主题（`light.css` 或 `dark.css`），并根据需求叠加应用专属的强调色包。请勿在应用样式表中覆盖 Kit 全局定义的 `--nimi-*` CSS 变量。

## Shell 桥接与认证接入

在渲染进程 (Renderer) 代码中，使用渲染安全的 Shell 导出：

```ts
import {
  createNimiLocalAppStandardShellSurface,
  installNimiShellRuntimeBridge,
} from '@nimiplatform/kit/shell/renderer/bridge';
import { createRendererEntryModuleLoader } from '@nimiplatform/kit/shell/renderer/bootstrap';
```

在渲染层启动时调用一次 `installNimiShellRuntimeBridge()`。`createNimiLocalAppStandardShellSurface()` 提供标准 Shell 实现，通过 `createNimiClient({ localApp: { standardShell } })` 组装由宿主绑定的 SDK 客户端。App 业务逻辑通过该客户端调用能力。

在 Electron 主进程 (Main) 与预加载脚本 (Preload) 中，使用专用导出：

```ts
import { createElectronRuntimeBridgeCommandNames } from '@nimiplatform/kit/shell/electron/main';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload';
```

切勿在渲染进程中导入 Electron 宿主模块；亦不可在 Shell 适配层中直接穿透调用 Runtime 私有底层 API。

## AI 能力配置面板

应用可直接接入标准模型配置组件，展示并管理 AI 参数：

```ts
import { ModelConfigAIConfigSurface } from '@nimiplatform/kit/features/model-config';
```

先通过 `client.aiConfig.get()` 读取配置，再将配置、版本及有效选择传给面板，并把 `client.aiConfig.listOptions(query)` 和 `client.aiConfig.overwrite(input)` 接到相应回调。只有提供版本和读写回调后，面板才开放编辑；否则显示只读视图。

- **本地能力 (Local)**：仅保存路由标记，复用 Runtime 主机为该能力选定的本地模型组 (Loadout)。
- **云端能力 (Cloud)**：用户可从 Runtime 安全选项中为当前账号选择合规的 Connector 与目标模型，并将确切的 `connectorRef` 与 `CloudModelTarget`（`target`）保存至 AIConfig。
- **职责划分**：这是持久化的配置选择，而非每次推理执行时的动态覆盖；Runtime 会在提交时校验并固化输入配置，模型就绪状态与实际推理执行依然分别独立判定。详见 [AI 配置](/zh/sdk/ai-config-surface)。

Agent Center 亦通过 `@nimiplatform/kit/features/agent-center/ui` 导出的 `AgentCenterAIConfigSection` 提供同款配置能力。

## 复用与集成规范

- 在手动实现 App 本地 UI 原语、用户认证流、Shell 胶水、AI 设置面板或聊天对话框前，建议先确认 Kit 是否已提供现成支持。
- 严格遵循公开子路径导出。若所需通用能力仍藏在 `kit/**/src` 内，应先在 Kit 中定义合规导出，再在应用中规范引用。
- 业务特有的页面排版、交互文案与业务决策严格保留在 App 内部。
- 底层推理语义与执行逻辑保留在 Runtime 与 SDK 中。

## 本地编译与检查验证

在 Nimi 根仓库运行：

```bash
pnpm --filter @nimiplatform/kit build
pnpm --filter @nimiplatform/kit test
pnpm check:nimi-kit
```

在生成的独立 App 仓库中运行：

```bash
pnpm run check
pnpm run test
```

## Desktop、Web 与 Android 的共享 App 会话

普通 App 通过 App Shell 提供账号和连接控件。页面保留 `<nimi-shell>`，从 `@nimiplatform/app-shell` 调用 `waitForNimiShell()` 后读取当前 scope。用 `<nimi-status-pill>` 展示账号与连接状态，用 `<nimi-model-pill slot-id="main">` 展示已声明的 `main` 槽位所选的模型。

| 载体 | 接入方式 |
| --- | --- |
| 原生 Electron | `@nimiplatform/app-shell/runtime` 提供渲染器桥接和桌面会话工厂。 |
| 受管网页和托管网页 | App Tools 通过 `nimiAppVitePlugin()` 注入 App Shell。 |
| Android 12+ Capacitor | `@nimiplatform/app-shell/mobile` 提供 `createMobileNimiAppSession`，该包也包含 `NimiAppAccess` 插件。 |

用户已登录时，主 Runtime 仍可能无法连接。发起业务操作时读取当前 scope 的 client 和 signal。scope 结束时停止观察该操作并丢弃迟到的结果。各端的准备步骤见[网页接入](/zh/start/connect-web-app)和 [Android 接入](/zh/start/connect-android-app)。

## Source Basis

- [`kit/README.md`](https://github.com/nimiplatform/nimi/blob/main/kit/README.md)
- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`apps/lab/src/lab/lab-ai-config-store.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-config-store.ts)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`packages/app-shell/src/core/web.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/web.ts)
- [`packages/app-shell/src/mobile.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/mobile.ts)
