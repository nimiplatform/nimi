<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-scaf-004","rule.nimi.platform.app-ecosystem.p-napp-042a"],"sources":["app-tools/bin/nimi-app.mjs","app-tools/lib/app-scaffold.mjs","app-tools/lib/vite-plugin.d.mts","app-tools/README.md"]} -->

# `nimi-app` CLI 与 Vite 插件参考

[创建应用](/zh/start/create-an-app)时，用下方带版本号的 `create` 命令。[接入已有项目](/zh/build/#adopt)时，先用 `pnpm exec nimi-app init --adopt --dry-run --json` 预览改动。

项目中安装 `@nimiplatform/app-tools` 后，用 `pnpm exec nimi-app <command>` 调用 CLI。`nimiAppVitePlugin()` 让 Vite 构建与开发服务器读取应用清单。发布时请看[桌面端](/zh/ship/desktop)或[网页与移动端](/zh/ship/web-and-mobile)指南。

## 命令总览

| 命令 | 职责 |
| --- | --- |
| `create` | 生成精简的 `@nimiplatform/app-shell` 初始模板（`nimi.app.yaml` v2、`NIMI_APP.md`、`index.html`、`src/main.ts`、`vite.config.ts`）。 |
| `init` | 生成托管工作流、`.agents/skills/nimi-app-lifecycle/SKILL.md`、`AGENTS.md` 托管区块以及 `.nimi/app-scaffold/lock.json`（或通过 `--adopt` 接入已有项目）。 |
| `sync` | 刷新托管工作流与指引并补齐缺失依赖，同时完整保留业务代码、`LICENSE`、`NIMI_APP.md`、App 选定的 Nimi 依赖版本范围以及 `nimi.app.yaml` 作者声明。 |
| `check` | 校验 `nimi.app.yaml` v2、AST 规则（Carrier 导入边界、`<nimi-model-pill slot-id>`、禁用退役 Kit/SDK 接口、`ai_slots`、`surface_tone`、隧道白名单安全）、`node_modules` 锁文件一致性以及生产/Storefront v2 门禁。 |
| `dev` | 启动桌面端监管的 Electron（`managed-web` / `native`）、免 TLS 本机 HTTP/WebRTC 网页开发（`--platform web`）、Realm HTTPS 网页开发（`--platform web --realm official\|local`）或移动端开发（`--platform mobile`）。 |
| `test` | 执行 `nimi.app.yaml` 中 `build.test_command` 或 `package.json`（`test:app` / `test`）定义的测试命令（`native` 可选）。 |
| `build` | 构建指定目标（`desktop-universal`、`windows-x86_64`、`macos-aarch64` 或 `web`）。 |
| `pack` | 确定性打包桌面端 `.nimiapp` 安装包（`--target` / `--aggregate`）或 Storefront v2 资源包（`--storefront --rev <int>`）。 |

## AI 开发技能包与 Nimi Coding 的职责边界 {#ai-guidance}

- **初始化前定位内置技能**：运行 `nimi-app --help`（含 `pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app --help`）会直接打印随包发布的 15 文件 `nimi-app-lifecycle` 技能包路径（`SKILL.md` + `references/*.md`）。AI Coding Agent 应在执行 `create` 或 `init --adopt` **之前**先读取该指南。详见[面向 AI Coding Agent 的引导入口](/zh/agent)与[用 AI 开发或适配 Nimi 应用](/zh/start/develop-with-ai)。
- **`init` 与 `sync` 维护哪些文件**：这两条命令会把 `.agents/skills/nimi-app-lifecycle/` 以及 `AGENTS.md` 中的 App Tools 托管段落同步到应用仓库。请将应用自身的定制说明写在托管区块之外，以便后续 `sync` 无损保留。
- **`@nimiplatform/nimi-coding` 的职责**：`@nimiplatform/nimi-coding` 是由 App Tools 在 `init`、`sync`、`check` 期间内部调用的工程同步工具（执行 `nimicoding sync --apply` / `--check` 以保持托管指引一致）。它**不是**你的 AI Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）的替代品，应用开发者无需手动运行 `nimicoding`。

## 命令签名与参数

### `nimi-app create`

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create \
  [--dir <path>] [--profile standalone] \
  [--carrier managed-web|native|web[,...]] \
  [--app-id <dotted.id>] [--version <semver>] [--title <title>] \
  [--package-name <name>] [--author <person-or-team>] [--json]
```

- 默认的 `managed-web` 项目在 Nimi 桌面宿主中运行，无需 React 或自行维护 Electron 主进程。
- 传入 `--carrier native` 时生成 Electron 主进程与预加载壳（`src-electron/`、`@nimiplatform/kit`、`@nimiplatform/app-shell/runtime`）。
- 支持逗号组合多个 Carrier（如 `--carrier managed-web,web`）。在交互式终端未传完整参数时会逐步引导填写并确认。

### `nimi-app init` 与 `nimi-app sync`

```bash
nimi-app init [--adopt [--input <json-path>]] [--dry-run] [--dir <path>] [--json]
nimi-app sync [--dry-run] [--dir <path>] [--json]
```

- 新项目标准流程：`create` -> `pnpm install` -> `pnpm exec nimi-app init` -> `pnpm exec nimi-app sync` -> `pnpm exec nimi-app check`。
- 首次接入既有项目：先准备好 `NIMI_APP.md` 与构建脚本，用 `init --adopt --dry-run --json` 预览变更，安装项目本地的 `@nimiplatform/nimi-coding`（由 App Tools 在内部自动调用以维护项目指南，应用开发者无需手动操作 `nimicoding`），再执行 `init --adopt`。

### `nimi-app check`

```bash
nimi-app check [--dir <path>] [--production] [--storefront] [--json]
```

- 每次运行都会核对 `node_modules/.pnpm/lock.yaml` 以及已安装的 `node_modules/@nimiplatform/*/package.json` 版本是否与 `pnpm-lock.yaml` 完全一致（同时覆盖远端仓库与本地 `.tgz` 覆写）。
- **`--production`**：禁止 `pnpm-workspace.yaml` 中的本地 `.tgz` 覆写，并检查发布门禁（发布前需在 GitHub 仓库配置 `NIMI_REPOSITORY_ADMIN_TOKEN`、开启 Release 不可变性并保护 `v*` / `web-v*` / `storefront-*-v*` 标签规则）。
- **`--storefront`**：校验 `metadata.storefront`（`schema_version: 2`）及多语言展示素材。

### `nimi-app dev`

```bash
nimi-app dev [--dir <path>] [--platform desktop|web|mobile] \
  [--port <1024..65535>] [--realm official|local] [--shell electron] \
  [--list-registrations | --resume <selector> | --new-registration] \
  [--cdp-port <1024..65535> | --no-cdp]
```

- **桌面端（`managed-web` / `native`）**：要求本机已登录 Nimi Home 并开启开发者模式。Electron CDP 默认自动选择环回端口（可用 `--cdp-port` 覆盖、在 `.env` 配置 `NIMI_APP_DEV_CDP_PORT` 固定端口，或用 `--no-cdp` 关闭）。可通过 `--list-registrations` 与 `--resume <selector>` 复用已有注册。
- **网页端（`--platform web`）**：在指定 `--port` 启动免 TLS 本机 HTTP/WebRTC 开发服务（`web-local-dev.mjs`，内联带严格 CSP 的授权页，未匹配的 `/api/*` 直接返回 `404`）。传入 `--realm official` 或 `--realm local` 可切换为 Realm HTTPS 开发模式，此时需通过进程环境变量或由 Vite `loadEnv(...)` 传给 `nimiAppVitePlugin({ env })` 提供 `NIMI_WEB_TLS_KEY` 与 `NIMI_WEB_TLS_CERT`（仅写在 `.env.local` 不会被自动加载，详见[接入 Web App](/zh/start/connect-web-app#https)）。
- **移动端（`--platform mobile`）**：执行 `nimi.app.yaml` 中声明的 `local_development.mobile.command`。

### `nimi-app test`、`build` 与 `pack`

```bash
nimi-app test [--dir <path>] [--json]
nimi-app build [--dir <path>] [--target <target-id>] [--production] [--json]
nimi-app pack [--dir <path>] \
  (--target <target-id> [--production] | --aggregate | --storefront --rev <int> [--production]) \
  [--json]
```

- 合法 `--target`：`desktop-universal`（`managed-web`）、`windows-x86_64` 与 `macos-aarch64`（`native`），以及 `web`。
- **本地 `.tgz` 覆写规则**：`pnpm-workspace.yaml` 中完整的 `.tgz` 覆写允许用于 `dev` 和本地验证用的 `pack --target <t> --production`，但在 `check --production`、`build --production`、`check/pack --storefront --production` 与 `web-release` 中会被强制拦截。
- `--aggregate` 用于汇总已构建目标包，不能与 `--target` 或 `--production` 同时使用。

### 测试本地包归档 {#local-archives}

在独立项目中测试尚未发布的 Nimi 开发包时，可在 `pnpm-workspace.yaml` 中指定完整的本地 `.tgz` 归档（自带 Electron 的 `native` 宿主还需补齐对应的 Kit 与平台 `protected-local` 归档），修改后重新运行 `pnpm install`：

```yaml
packages:
  - .
overrides:
  '@nimiplatform/app-tools': file:../nimi-packages/nimiplatform-app-tools-0.17.0.tgz
  '@nimiplatform/app-shell': file:../nimi-packages/nimiplatform-app-shell-0.26.0.tgz
  '@nimiplatform/sdk': file:../nimi-packages/nimiplatform-sdk-0.26.0.tgz
```

在执行 `check --production`、`build --production`、Storefront 校验或 Hosted Web 发布构建前，必须恢复为已发布的 npm 版本范围。

## `nimiAppVitePlugin()` 参考

从 `@nimiplatform/app-tools/vite` 导入：

```ts
import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig({
  base: './',
  plugins: [nimiAppVitePlugin()],
  build: { outDir: 'dist/renderer', emptyOutDir: true },
});
```

### 配置项（`NimiAppVitePluginOptions`）

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `root` | `string` | 可选，指定包含 `nimi.app.yaml` 的项目根目录。 |
| `env` | `Record<string, string \| undefined>` | 可选，自定义环境变量映射。 |
| `release` | `boolean` | 开启 Hosted Web 发布包输出（生成 `nimi-web-bundle.json` 与标准 `shell_bootstrap`，并拒绝 `__nimi/**` 与 `_releases/**/*.html` 产物）。 |
| `credentialMode` | `'same-origin-cookie'` | 配置 Hosted Web 同源 Cookie 凭据模式。 |
| `shellDistDir` | `string` | 显式指定 `@nimiplatform/app-shell` 浏览器静态资源目录。 |
| `injectShell` | `boolean` | 控制开发模式是否自动注入壳层启动脚本。 |

### 开发服务器注入行为

- 自动将 `nimi.app.yaml` 中的配置（`ai_slots`、`surface_tone`、`access_mode`、`remote_access`）经 XSS 转义后注入 `#nimi-shell-bootstrap`。
- 为 `web` 和 `managed-web` 挂载 `/__nimi/shell/dev/shell.js`（及按需加载的 `/__nimi/shell/dev/agent-center.js`）；当配置了 `remote_access.mode: pc-app-tunnel` 时，同步阻塞加载 `/__nimi/shell/dev/shell-preload.js`（不使用 Service Worker）。
- 其余 `/__nimi/*` 路径与未匹配的 `/api/*` 请求一律返回 `404`。
- 如果使用自定义 Express 或 Next.js 服务，可在自有路由之前挂载 `@nimiplatform/app-tools/web/server` 导出的 `createNimiLocalWebDevServer({ root })`。

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/app-scaffold.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-scaffold.mjs)
- [`app-tools/lib/vite-plugin.d.mts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/vite-plugin.d.mts)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
