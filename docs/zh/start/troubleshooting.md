<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.connection-lifetime","rule.nimi.runtime.service-operations.r086"],"sources":["app-tools/scripts/dev-shell.mjs","runtime/cmd/nimi/runtime_health_commands.go","scripts/dev-app.mjs","packages/app-shell/src/core/app-session.ts"]} -->

# 故障排查

先找到与你遇到的情况最接近的一项。想[交给 AI 排查归因](#ai-triage)，还是手动检查[没能启动](#launch)、[连不上](#session)、[没收到回复](#model)、[远程访问失败](#remote)或[构建报错](#build)？

## 让 AI Coding Agent 帮你排查归因 {#ai-triage}

如果正在配合 AI Coding Agent 开发，可以直接使用[排查问题与归因修复提示词](/zh/start/develop-with-ai#troubleshoot)，并提供四项具体线索：

1. **运行方式**（桌面 `pnpm dev`、已安装的 `.nimiapp`、本机 Web 联调、Hosted Web 或 Android）。
2. **触发前的精确操作步骤**。
3. **预期结果与实际现象**（附截图或终端报错输出）。
4. **可见的错误标识**（`reasonCode`、`actionHint`、`traceId` 或 `nimi-app check` 报错）。

Agent 会按项目内的 `nimi-app-lifecycle` 指南（含 `references/platform-gaps.md`）先定位根因，明确区分业务代码问题、清单/槽位适配问题、本机环境/模型未就绪，以及真正的 Nimi 平台缺口。

## 应用没有启动 {#launch}

| 现象 | 常见原因 | 处理方式 |
| --- | --- | --- |
| v2 项目启动时报 `local-development-project-changed` | Home 版本过旧或已注册项目发生变化 | 桌面开发需要 [Home 0.3.0-rc.1 或更高版本](/zh/start/install)（请升级至最新公开 Beta `0.3.0` 或更高版本，并在更新后重启 Home）。如果版本已满足要求，检查项目路径、`app_id` 和 `package.json` 中的开发脚本。 |
| `pnpm dev` 无法注册或拉起开发中的应用 | Nimi Home 未启动、未登录，或未开启**开发者模式** | 打开 **Nimi Home** 并完成登录，在 **设置 → 开发者模式** 中启用后再运行 `pnpm dev`。 |
| 在终端直接执行 `nimi serve` 报错 | `nimi serve` 仅用于后台守护进程拉起 | 日常开发由 Nimi Home 管理 Runtime；若参与主仓库源码开发，请使用 `pnpm dev:runtime`（见 [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)）。 |
| 不确定 Windows 安装版的服务是否在运行 | 后台服务已停止或不健康 | 用 `nimi status`、`nimi health --json` 或 `nimi doctor` 查看服务状态。服务停止时可用 `nimi start` 启动。登录和模型状态需在 Home 中另行确认。macOS 和 Linux 由桌面端直接管理 Runtime。 |
| `local-development-cdp-configuration-conflict` | Nimi Home 已用不同的 CDP 参数启动了同一个开发应用 | 在 Nimi Home 中正常停止该应用，再使用 `pnpm dev -- --resume <selector>` 搭配目标端口复用原注册项，不要通过新建注册项绕过冲突。 |

## 登录后仍连不上 Runtime {#session}

应用代码始终通过 `<nimi-shell>` 与 `@nimiplatform/app-shell` 的 `waitForNimiShell()` 获取 Runtime 客户端：

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

const shell = await waitForNimiShell();
const scope = shell.scope; // 登录且成功连上 Runtime 后才非空
```

| 现象 | 常见原因 | 处理方式 |
| --- | --- | --- |
| `shell.scope` 一直为 `null` | 用户未登录，或已登录但 Runtime 尚未连上 / 正在恢复 | 检查 `shell.snapshot.identity.status`、`shell.snapshot.runtime.status` 与 `shell.snapshot.issue`。界面上应将“登录态”与“Runtime 连接态”分开提示，并引导调用 `shell.openCenter({ section: 'account' })`。 |
| `principal-unauthorized` 或受保护接口被拒绝 | 在应用里直接构造了独立 gRPC 客户端（如 `createNimiClient({ appId, ... })`），或 `nimi.app.yaml` 缺少所需 `app_access` 权限域 | 改用 `shell.scope.client`（`NimiAppRuntimeClient`），并核对 `nimi.app.yaml` 的 `app_access` 是否声明了对应权限域（例如调用 AI 需要 `runtime.consume`）。 |
| 登出或切换账号后旧请求结果覆盖了界面 | 应用未监听 `scope.signal` 与 `nimi:revoked`，导致在途流式响应写回新视图 | 发起请求时传入 `AbortSignal.any([scope.signal, controller.signal])`；收到 `nimi:revoked` 立刻中止任务并清空草稿与列表；在 `nimi:scope-change` 时按新作用域重新加载数据。 |

## 选过模型仍然无法生成 {#model}

界面上应明确区分三种状态：**已配置（Configured）**（槽位已绑定模型或连接器）、**已就绪（Prepared）**（本地引擎与权重已在 PC 上完成准备）、**运行中（Running）**（实际调用正常执行）。

| 现象 | 常见原因 | 处理方式 |
| --- | --- | --- |
| `AI_CONFIG_NOT_FOUND` 或 `slot.source === 'unset'` | 声明的 `slot_id` 尚未保存模型配置，且没有可用的账号默认配置 | 调用 `shell.openCenter({ section: 'models', slotId: 'main' })`（或点击 `<nimi-model-pill slot-id="main">`），让用户在 Nimi Center 中选定本地、本机服务（外部执行器）或云端模型。 |
| 槽位已配置，但调用时报资源未就绪 | 本地模型仅下载了权重但未完成 Loadout 准备，或云端连接器密钥缺失/失效 | 在 PC 端打开 **Nimi Home → AI 能力** 完成本地 Loadout 准备，或在 **Nimi Home → 云端服务** 核对云端连接器凭证。仅下载模型文件并不等同于已就绪。 |
| `EXTERNAL_EXECUTOR_NOT_FOUND` / `EXTERNAL_EXECUTOR_DISABLED` 或外部服务不可达 | 已配置的外部执行器（如本机 Ollama 或 ComfyUI）未启动、已禁用或地址不可达 | 确认该外部服务已在对应地址运行，并在 **Nimi Home** 中测试并重新启用（详见[云端连接器与外部执行器](/zh/runtime/connectors-and-providers)）。 |
| 槽位列表里不显示云端模型 | `nimi.app.yaml` 中为该 `ai_slots` 设置了 `local_only: true` 或限制了 `allowed_routes` | Runtime 会强制执行清单中的 `local_only` 下限，即使运行期调用 `setDeclaredSlots()` 也无法放宽。仅在业务允许上云时再修改清单。 |
| 云端文本生成被拦截（`AI_CONTENT_FILTER_BLOCKED`） | 发往云端的提示词或工具参数命中了出站密钥检测规则（如 PEM 私钥或 GitHub PAT） | 使用 `extractNimiErrorFields(error)` 向用户展示结构化的 `reasonCode` 与 `actionHint`，同时保留用户草稿以便删去敏感内容或改用本地模型。详见[AI 风险控制](/zh/runtime/ai-risk-control)。 |

## 网页、Android 或本地接口连接失败 {#remote}

| 观察到的状态 | 原因与下一步 |
| --- | --- |
| 已登出或登录事务过期 | 通过应用的官方浏览器入口重新发起登录，确认注册的 origin 与回调地址完全一致。 |
| 未找到主 PC Runtime | 在 PC 端 **Nimi Home** 发起主 Runtime 绑定，并在 `https://nimi.ai/account` 完成确认。 |
| 停留在 `awaiting-pc-approval` | 请求了 Tier-2 高权限（如 `remote.tunnel`、更广的 Agent/集成域或 `official_manager`）或来源发生实质修订时，需要在主 PC 的 **Nimi Home → 连接与接入** 中确认一次。 |
| 已登录但 WebRTC 直连失败 | 检查 PC 是否在线且已绑定为主 PC、Home 已开启远程访问且该来源未在 **Nimi Home → 连接与接入** 中被暂停、Realm 环境一致、浏览器信任站点 HTTPS 证书（正式/联调 Web），以及两端网络是否支持直连（纯 STUN 规则见[账号与会话认证](/zh/runtime/account-and-session)）。 |
| `pc-app-tunnel` 请求返回 `404` 或 `app-not-running` | 核对请求路径与 HTTP 方法是否精确声明在 `nimi.app.yaml` 的 `remote_access.routes` 中（`/api/*` 通配与 `/api/admin` 等保留前缀会被拦截）。查看 `shell.tunnelStatus`，如需按需唤醒 PC 端应用，请在 Home 中为该安装实例开启远程唤醒策略。 |
| 提交持久化 Job 后断连 | 切勿自动重放 `Submit`。重连后用提交前保存的 `clientSubmissionId` 调用 `lookupSubmission` 核对原任务，详见[流式与异步任务](/zh/runtime/streaming)。 |
| Android `android-dev-scheme` 被官方 Realm 拒绝 | `android-dev-scheme` 仅限显式指定 `--realm local` 的本地开发使用。对接官方 Realm 的调试与发布构建必须使用经系统校验的 HTTPS App Link（`android-app-link`）。见[接入 Android 应用](/zh/start/connect-android-app)。 |

## 安装依赖、构建或检查失败 {#build}

拉取代码或升级包版本后，按以下顺序校验项目健康度：

```bash
pnpm install --frozen-lockfile
pnpm run sync
pnpm run check
pnpm run test
```

| `nimi-app check` 报错 | 原因与修复方式 |
| --- | --- |
| `node_modules` 版本陈旧 | 已安装的 `@nimiplatform/*` 版本与 `pnpm-lock.yaml` 不一致。重新运行 `pnpm install`，不要手改 `node_modules` 内容。 |
| 命中已退役的清单字段或配置文件 | `nimi.app.yaml` 仍包含 v1 字段（`platform`、`storage`、`version`、`metadata.readme`、`required_standardized_feature_refs`）或残留 `.nimi/config/build-profile.yaml`。请按[开发 App](/zh/build/)迁移到 `schema_version: 2`（`carriers`、内联 `build`、`ai_slots`、`locales`）。 |
| `<nimi-model-pill>` AST 规则报错 | 误用了原生 HTML 的 `slot="main"` 而非 `slot-id="main"`，或引用的 `slot-id` 未在 `nimi.app.yaml` 中声明。 |
| 导入 `@nimiplatform/app-shell/runtime` 报错 | `managed-web` 与 `web` 应用禁止直接导入 `@nimiplatform/app-shell/runtime` 或 `@nimiplatform/app-shell/mobile`；仅导入 `@nimiplatform/app-shell` 并通过 `nimiAppVitePlugin()` 挂载 `<nimi-shell>`。 |
| 导入已退役的 Kit / SDK 符号报错 | 普通 App 禁止再使用 `ModelConfigAIConfigSurface`、`AppModelConfigSurface`、`@nimiplatform/kit/auth/app` 或 `@nimiplatform/sdk/ai-runner`。请改用 Nimi Center（`shell.openCenter(...)`）与 `@nimiplatform/sdk/ai`。 |
| `--production` 拒绝本地 `.tgz` 或 `workspace:*` | 在运行生产校验、Storefront 打包或 Hosted Web 构建前，将 `package.json` 与 `pnpm-workspace.yaml` 中的本地归档或工作区依赖替换为已发布的 npm 版本范围。 |

## Source Basis

- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
- [`runtime/cmd/nimi/runtime_health_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/runtime_health_commands.go)
- [`scripts/dev-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/dev-app.mjs)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
