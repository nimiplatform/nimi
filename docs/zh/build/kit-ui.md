<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.p-design-002b","rule.nimi.platform.ui-design-system.p-design-005","rule.nimi.platform.ui-design-system.p-design-022a"],"sources":["kit/package.json","kit/DESIGN.md","config/platform-nimi-ui-themes.yaml","app-tools/lib/app-ast-checks.mjs"]} -->

# 用 Kit 构建 React 界面

给媒体工作台添加导出对话框时，可以使用 Kit 的无障碍按钮、对话框和明暗主题。它也提供聊天、媒体和生成等整套功能视图。

只需要 Nimi 登录和模型选择？用 [App Shell](/zh/build/app-shell) 即可，`managed-web` 和 `web` 可以沿用原有前端。自带 `native` Electron 宿主时，需要 Kit 提供的主进程和预加载桥接，是否使用 Kit 界面组件仍由你决定。

## 1. 安装 Kit 和 Tailwind v4 主题

在 React 19 项目中安装 **Tailwind CSS v4**（如 `tailwindcss` 与 `@tailwindcss/vite`）及[配套版本](/zh/start/install#packages)的 Kit。检查 `react` 和 `react-dom` 是否满足 `^19.0.0`。

```bash
pnpm add @nimiplatform/kit@0.26.0
```

在样式入口先引入 Tailwind v4，再引入 Kit 的样式与基础主题文件：

```css
@import 'tailwindcss';
@import '@nimiplatform/kit/ui/styles.css';
@import '@nimiplatform/kit/ui/themes/light.css';
@import '@nimiplatform/kit/ui/themes/dark.css';
/* 可选：适合高信息密度桌面工作台的紧凑模式 */
@import '@nimiplatform/kit/ui/themes/nimi-density-compact.css';
```

切暗色模式时，在根节点设置 `data-nimi-scheme="dark"`（或 `.dark` 类），建议直接同步到 App Shell 提供的 `shell.resolvedTone`（`'light' | 'dark'`）。Nimi Center 的强调色和明暗样式由 `--nimi-shell-accent`、`--nimi-shell-tone` 控制；Kit 界面使用 `var(--nimi-*)` 语义变量。要加入品牌色，可在应用自己的节点上使用 `color-mix(...)`，保留全局变量。旧版强调色样式的迁移见 [v1 清单迁移说明](/zh/reference/manifest#v1-migration)。

## 2. 基础组件与 `<Surface material>`

从 `@nimiplatform/kit/ui` 导入基于 Radix UI 与 CVA 构建的无障碍基础组件，并按需引入 `/ui/a11y` 和 `/ui/motion` 辅助能力：

```tsx
import { Button, Dialog, IconButton, Surface, cn } from '@nimiplatform/kit/ui';
import { VISUALLY_HIDDEN_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { usePrefersReducedMotion } from '@nimiplatform/kit/ui/motion';
```

### 选择适合当前内容的面板材质

使用 `<Surface material="...">`（或 `data-nimi-material="<tier>"`）设置面板与浮层材质，不要手写 `rgba(...)` 玻璃背景、行内 `backdrop-filter` 或任意 `backdrop-blur-*` 工具类：

| 材质层级 | 背景模糊 Token | 典型适用场景 |
| --- | --- | --- |
| `solid` | 无（使用 `surface.*` 纯色） | 表单、高密度数据表格、主体阅读区域 |
| `glass-thin` | `backdrop.blur_thin` | 轻量悬停层与低遮挡浮层 |
| `glass-regular` | `backdrop.blur_regular` | 抽屉、悬浮侧栏、弹出菜单、下拉面板 |
| `glass-thick` | `backdrop.blur_strong` | 盖在动态内容或媒体画布之上的弹窗 |
| `glass-chrome` | `backdrop.blur_chrome` | 顶部栏、命令面板等系统级界面壳层 |

```tsx
<Surface material="glass-thick" className="rounded-xl p-5">
  <h2>导出设置</h2>
  <Button tone="primary">导出</Button>
</Surface>
```

完整的语义 Token 清单、字号阶梯、圆角与组件组合规范请参阅 [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md)。

## 3. 公开功能模块与 Electron 宿主入口

仅通过 `kit/package.json` `exports` 中声明的公开子路径导入（禁止深层导入 `kit/**/src`）：

| 类别 | 公开子路径 | 说明 |
| --- | --- | --- |
| UI、窗口壳层、动效与无障碍 | `@nimiplatform/kit/ui`、`/ui/app-chrome`、`/ui/icon-frame`、`/ui/motion`、`/ui/a11y` | React 19 基础组件与桌面窗口壳层辅助 |
| 共享功能模块 | `@nimiplatform/kit/features/{chat,avatar,generation,media,agent-realtime}`（含对应 `/headless`、`/ui`、`/runtime`） | 可复用的对话、Avatar、媒体与生成模块 |
| 纯逻辑工具 | `@nimiplatform/kit/core/{navigation,app-commands,audio,storage-json,app-record-storage,app-asset-media,offline-coordinator,notifications,desktop-open,openai-compat}` | 导航、存储、音频与 OpenAI 兼容编解码工具 |
| 原生 Electron 宿主（仅 `native` 载体） | `@nimiplatform/kit/shell/electron/{main,preload,preload-cjs,host-profile}`、`@nimiplatform/kit/shell/renderer/{bridge,bootstrap,host}` | 受保护本地 Electron 主进程/预加载/渲染桥；切勿导入浏览器构建 |
| 可观测性与错误边界 | `@nimiplatform/kit/telemetry`、`/telemetry/error-boundary` | React 错误边界与结构化遥测 |

## 4. 保留现有的账号和模型入口

要让用户选择模型，使用 `<nimi-model-pill slot-id="...">` 或 `shell.openCenter({ section: 'models', slotId })`。登录和会话由 `@nimiplatform/app-shell` 提供。如果 `nimi-app check` 报告导入了 Home 专用的模型设置组件或已移除的认证入口，请按 [v1 迁移对照表](/zh/reference/manifest#v1-migration) 替换。

## Source Basis

- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md)
- [`kit/README.md`](https://github.com/nimiplatform/nimi/blob/main/kit/README.md)
- [`config/platform-nimi-ui-tokens.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-tokens.yaml)
- [`config/platform-nimi-ui-themes.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-themes.yaml)
- [`config/platform-nimi-ui-primitives.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-primitives.yaml)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
