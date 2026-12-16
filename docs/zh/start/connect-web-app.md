<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.hosted-web-publication","rule.nimi.platform.remote-clients.web-registration","rule.nimi.sdks.client-core.remote-runtime-carrier","rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.direct-transport"],"sources":["app-tools/package.json","app-tools/bin/nimi-app.mjs","app-tools/lib/vite-plugin.mjs","app-tools/lib/web-development.mjs","app-tools/lib/web-local-dev.mjs","packages/app-shell/src/core/web.ts","sdks/typescript/runtime/remote.ts","examples/apps/pc-app-tunnel/nimi.app.yaml","examples/remote-runtime-web/README.md"]} -->

# 在浏览器里使用主电脑的 AI

网页负责呈现界面，用户的主电脑负责处理 Nimi 请求，两端通过 WebRTC 点对点直连，不经云端中继。本机推理停留在用户主电脑（不会把提示词发往 Realm）；若用户选择了外部执行器（如 Ollama/ComfyUI）或云端服务，则由主电脑将请求所需上下文发往对应目标。

先[在同一台电脑上试用](#local)。要在另一台设备上验证登录与连接，请走 [HTTPS 联调](#https)。已有网站账号和后端时，先看[部署选择](#hosting)。

## 1. 给项目添加浏览器入口

[入门模板](/zh/start/create-an-app)已经包含 `web`。刚运行过这个模板，可以直接进入[第 2 步](#local)。

::: details 从空目录创建同时支持桌面和网页的项目
先[准备开发环境](/zh/start/install)。创建时核对预览并输入 `y`。

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create \
  --dir my-web-app \
  --carrier managed-web,web \
  --app-id com.example.studio \
  --version 0.1.0 \
  --title "My Web App" \
  --package-name my-web-app \
  --author "Your Team"
```

```bash
cd my-web-app
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```
:::

已有项目可按[接入指南](/zh/build/#adopt)保留自己的构建与测试命令。在 `nimi.app.yaml` 的 `carriers` 中加入 `web`，为 `local_development.web.command` 指定真实的前端脚本，例如 `pnpm run dev:web-renderer`。同时支持桌面端时，保留原来的 `local_development.electron`。对照[完整清单](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)核对配置。

在 `index.html` 中挂载一次 `<nimi-shell>`，在 `vite.config.ts` 中注册 `nimiAppVitePlugin()`。开发时由插件注入运行脚本，正式托管时由 Hosted Web 注入，无需自行导入 `@nimiplatform/app-shell/runtime`。

## 2. 在本机调试网页 {#local}

打开 Home，登录并开启**开发者模式**。在项目目录运行下面的命令。本机调试不需要 TLS 证书、公开域名或 Registry 准入。

```bash
pnpm exec nimi-app dev --platform web
```

在 Home 确认开发项目，打开终端打印的本机地址，按网页提示授权。为 `main` 选择可用模型并发送一个问题，确认浏览器中能收到完整回复。网页通过 HTTP 加载，AI 调用通过 WebRTC 直连。未匹配的 `/api/*` 请求返回 `404`。

若使用 Express 或 Next.js 自定义开发服务器，需由 `nimi-app dev --platform web` 拉起服务，先 `await` 调用 `@nimiplatform/app-tools/web/server` 的 `createNimiLocalWebDevServer({ root })`，将返回的 `middleware` 挂在业务路由之前，并严格监听其返回的 `port` 与 `host`（否则受保护校验会返回 `403`）：

```ts
import { createServer, type RequestListener } from 'node:http';
import { createNimiLocalWebDevServer } from '@nimiplatform/app-tools/web/server';

export async function startDevServer(handleRequest: RequestListener) {
  const nimi = await createNimiLocalWebDevServer({ root: process.cwd() });
  return createServer((req, res) => {
    nimi.middleware(req, res, () => handleRequest(req, res));
  }).listen(nimi.port, nimi.host);
}
```

把 Express 应用或准备好的 Next.js 请求处理函数传给 `startDevServer`，由它启动唯一的 HTTP 监听器。

### 在其他设备验证 HTTPS 登录 {#https}

如需基于已准入的 Registry 来源测试完整的 Realm OAuth 登录与跨设备 HTTPS 访问：

1. 在 `nimi.app.yaml` 的 `local_development.web` 中填写已准入的 `origin`、`redirect_uri`、`client_id`、`realm_environment_id`、`realm_url` 与 `official_web_url`（向 Registry 申请正式 Web 来源准入的步骤见[发布 Web 与移动端应用](/zh/ship/web-and-mobile)）。
2. 把浏览器信任的证书和私钥路径传给 Vite 插件。插件读取 `process.env` 或显式传入的 `options.env`。如果只写在 `.env.local`，插件可能收不到路径，Vite 仍会用 HTTP 启动。任选下面一种方式。

- **方式一：直接将两个环境变量传给 `nimi-app dev` 启动进程**

```bash
NIMI_WEB_TLS_KEY=./certs/dev-key.pem \
NIMI_WEB_TLS_CERT=./certs/dev-cert.pem \
pnpm exec nimi-app dev --platform web --realm official
```

- **方式二：在 `vite.config.ts` 中用 Vite 的 `loadEnv` 读取 `.env.local` 并通过 `{ env }` 传给 `nimiAppVitePlugin({ env })`**

```ts
import { defineConfig, loadEnv } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'NIMI_WEB_TLS_');
  return {
    base: './',
    plugins: [nimiAppVitePlugin({ env })],
    build: { outDir: 'dist/renderer', emptyOutDir: true },
  };
});
```

随后运行 `pnpm exec nimi-app dev --platform web --realm official`（联调本地非生产 Realm 时使用 `--realm local`）。

3. 启动后请核对 Vite 实际打印的 `https://...` 监听地址（协议、主机名与端口），确认与 `nimi.app.yaml` 中已登记的 `origin` 和 `redirect_uri` 完全一致，并确保测试证书已加入浏览器信任后再验证 Realm 登录。

## 3. 远程审批与断线处理

远程网页通过 Realm 登录后，经 WebRTC（`nimi-runtime-v1`，纯 STUN 直连，详见[账号与会话认证](/zh/runtime/account-and-session)）连接主电脑。

- **基础访问（Tier 1）**覆盖仅声明 `{runtime.consume, realm.data, app.activity}` 的普通 App，登录同意后自动放行；**高权限访问（Tier 2）**（`remote.tunnel`、更广 Agent/集成域或 `official_manager`）会停留在 SDK/App Shell 阶段 `'awaiting-pc-approval'`，需用户在主电脑的 **Nimi Home → 连接与接入** 中确认一次——完整分层规则见[App 访问权限](/zh/reference/app-access)。

### 断线恢复

短暂断线时保留用户草稿（15 秒宽限期见[账号与会话认证](/zh/runtime/account-and-session)），不要自动重放中断的流或任务；提交持久化任务前先保存 `clientSubmissionId`，重连后通过 `lookupSubmission` 核对状态（详见[流式与异步任务](/zh/runtime/streaming)）。

## 4. 通过 `pc-app-tunnel`（WebRTC DC2）访问本机 API

如果你的应用在用户 PC 上带有本地 HTTP 或 WebSocket 后端（例如本地工作区服务或文档索引器），可以通过第二条 WebRTC DataChannel（`nimi-app-tunnel-v1` / DC2）把**显式白名单内的 `/api/*` 路由**安全暴露给远程 Web 会话，无需在路由器上做端口映射或将本机暴露到公网。

[`examples/apps/pc-app-tunnel/`](https://github.com/nimiplatform/nimi/tree/main/examples/apps/pc-app-tunnel) 演示了 `nimi.app.yaml` v2 的 `remote_access` 声明、前端相对路径 `fetch('/api/notes')` 调用，以及本地 Node HTTP 服务配合 Vite 代理的本机联调（复制该目录后按已有项目执行 `pnpm install && pnpm exec nimi-app init --adopt && pnpm install && pnpm run sync && pnpm run check && pnpm run build`）：

1. 在 `nimi.app.yaml` 中声明 `remote.tunnel` 权限，并逐条列出允许穿透的路由与方法：

```yaml
app_access:
  - remote.tunnel
remote_access:
  mode: pc-app-tunnel
  routes:
    - path: /api/notes
      methods: [GET, POST]
      kind: http
    - path: /api/notes/:id
      methods: [GET, DELETE]
      kind: http
```

`/api/*` 通配符以及 `/api/admin`、`/api/system`、`/api/mcp-servers`、`/api/internal`、`/__nimi` 等保留前缀会被 `nimi-app check` 与 Runtime 拒绝。

2. 前端代码直接发起标准相对路径请求（`fetch('/api/notes')`、`EventSource` 或 `WebSocket`），无需拼写 PC IP 或手写隧道封装：

```ts
const response = await fetch('/api/notes', { method: 'GET' });
```

调试 `pc-app-tunnel` 时，先单独验证本地后端和 Vite 代理，再确认 PC 端应用（桌面端或本机伴随进程）已在 Home 中注册并运行对应的本地后端目标；接着在注入了 `shell-preload.js` 的受监督 App 窗口中验证白名单拦截（无可用隧道时会直接返回 HTTP `503` `TUNNEL_UNAVAILABLE`），最后在 **Nimi Home → 连接与接入** 完成 Tier-2 确认后跨设备实测 DC2 转发，并观察 `shell.tunnelStatus`（`ready`、`app-not-running`、`waking`、`wake-failed`、`unavailable`；按安装实例的远程唤醒开关由用户在 Nimi Home 中控制）。

## 5. Hosted Web 与自托管外部站点对比 {#hosting}

根据你的产品形态选择合适的部署模式：

| 模式 | 适用场景 | App Shell 与认证方式 |
| --- | --- | --- |
| **Hosted Web（`https://<slug>.nimi.xyz`）** | 无自有账号后端的标准 Nimi App（`managed-web,web` 或 `web` 载体） | 在清单中声明永久 `public_slug`，用 `vite build --mode web-release` 构建并提交 Registry。Cloudflare `HTMLRewriter` 在边缘注入 `#nimi-shell-bootstrap` 与 `/__nimi/shell/<version>/*`，同时保持你的 ZIP32 发布包不可变。详见[发布 Web 与移动端应用](/zh/ship/web-and-mobile)。 |
| **自托管外部站点** | 已拥有**独立用户账号体系与后端**的现有网站，希望为用户提供浏览器直连 PC 的 AI 能力 | 部署在自有已准入 HTTPS 域名上，站点服务端负责身份关联与信令协调（不代理 AI 请求、不持有 Runtime 凭证），并通过 `accountBinding` 将 Nimi 会话绑定到站点已校验的当前用户。参考 [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web)。 |

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/vite-plugin.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/vite-plugin.mjs)
- [`app-tools/lib/web-development.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-development.mjs)
- [`app-tools/lib/web-local-dev.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-local-dev.mjs)
- [`packages/app-shell/src/core/web.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/web.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`examples/apps/pc-app-tunnel/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/pc-app-tunnel/nimi.app.yaml)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)
