<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.hosted-web-publication","rule.nimi.platform.app-ecosystem.hosted-web-preview-sandbox","rule.nimi.platform.remote-clients.web-registration","rule.nimi.platform.remote-clients.android-registration"],"sources":["app-tools/README.md","app-tools/lib/hosted-web-release.mjs","apps/hosted-web/README.md","examples/remote-runtime-web/README.md"]} -->

# 发布网页端和 Android 应用

同一个应用可以有多个独立的发布版本。网页端和 Android 都需要用户授权并直连主电脑才能调用 Nimi AI。在发布前，用目标设备验证登录和一次真实调用。

| 准备交付什么 | 选择 | 谁来维护 |
| --- | --- | --- |
| 静态网页 | [Hosted Web](#hosted) | 你发布静态包，Nimi 管理域名和托管。 |
| 已有网站和账号系统 | [自有 HTTPS 域名](#self-hosted) | 你保留业务后端和网站账号，接入 Nimi 登录与直连。 |
| Android 应用 | [签名包与 App Link](#android) | 你构建、签名和分发应用。 |

## 1. 使用 Hosted Web 发布静态网页 {#hosted}

审核生效后，用户从 `https://nimi.ai/apps/<slug>` 的产品介绍页进入 `https://<slug>.nimi.xyz`。你无需自备 Cloudflare 账号或维护 DNS。应用本身需要的业务后端仍由你提供。

如果网页在没有账户或模型时也有用，可以实现 `guest-preview`。例如，先展示可操作的本地画布，到用户请求生成时再引导连接。访客状态下没有 `shell.scope`，不能调用 Nimi AI 或 Nimi 托管存储。

### 准备与构建 Hosted Web 发布包

1. 确定永久的 **`public_slug`** 并写入 `nimi.app.yaml`（`carriers` 必须包含 `web`）。
2. 执行 `pnpm exec nimi-app sync` 并提交生成的 `.github/workflows/nimi-web-release.yml`。
3. 打标签前先在本地验证正式构建产物：

```bash
NIMI_WEB_VERSION=0.1.0 NIMI_WEB_ARCHIVE=nimi-web-0.1.0.zip \
  pnpm exec vite build --mode web-release
```

App Tools 会生成包含规范 `shell_bootstrap` 元数据的 `nimi-web-bundle.json`，并强制校验归档边界：

- 应用 ZIP32 归档保持不可变，且**严禁包含** `__nimi/**` 或 `_releases/**/*.html` 路径。
- 不要把 `@nimiplatform/app-shell/runtime` 打包进 Web 构建输出目录（默认为 `dist/renderer`；仅同时包含 `native` 与 `web` 的混合应用使用 `dist-web`）。边缘 Hosted Web Worker（`apps/hosted-web`）会在响应 HTML 时通过 Cloudflare `HTMLRewriter` 注入 `<script type="application/json" id="nimi-shell-bootstrap">`、按需阻塞加载的 `/__nimi/shell/<version>/shell-preload.js`（用于 `pc-app-tunnel`）以及 `/__nimi/shell/<version>/shell.js`，并在打开伙伴管理时懒加载 `agent-center.js`。
- 在 CI 中，`.github/workflows/nimi-web-release.yml` 会执行 `build:web:release`（若未定义则回退到 `build:release`），且**不需要**配置 `NIMI_REPOSITORY_ADMIN_TOKEN`（该密钥仅用于桌面端 `nimi-app-release.yml` 发布）。

### 提交审核并验证上线版本

在[发布设置](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#publishing-on-github)中检查仓库的标签保护、不可变 Release 和工作流读取仓库设置的权限。

1. 在 GitHub 仓库开启 **Release immutability**，并为 `web-v*` 创建保护标签规则集（禁止更新与删除）。
2. 推送严格匹配 `web-vX.Y.Z` 格式（三段语义化版本，不含额外预发布后缀）的附注标签：

```bash
git tag -a web-v0.1.0 -m "Hosted Web 0.1.0"
git push origin web-v0.1.0
```

3. 将本次发布包与 Hosted 来源一并提交至 [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry#remote-application-sources)。
4. 审核并同步生效后，应用即在 `https://<slug>.nimi.xyz` 提供访问。当**已发布的** Hosted Web 应用需要展示不可信的 HTML 内容预览（如生成的网页片段）时，可通过无 Cookie 的 `https://sandbox.nimi.xyz/frame` iframe 与 `postMessage`（`nimi:sandbox-ready` -> `nimi:sandbox-render`）隔离渲染；该沙箱不接入任何 Cloudflare D1/R2 存储，也无法触碰生产协调 Cookie（`__Host-nimi_rc`），它不用于托管或预览未过审的应用包。

打开正式地址，检查首次授权、连接和一个真实任务。若支持访客预览，先在未登录时确认基础功能可用，再连接主电脑验证 AI 调用。首次授权、高权限确认与连接细节见[远程访问指南](/zh/start/connect-web-app)。

### 回滚或暂停服务

- **显式版本切换**：发布生效后，当前线上版本会持续按已同步的 Cloudflare R2/D1 状态提供服务，直到执行显式的升级、回滚或暂停操作。
- **暂停与目录隐藏分离**：从公共 Storefront 目录隐藏应用并不等同于暂停服务。一旦显式暂停某个产品或 Web 来源，边缘 Worker 会在读取缓存之前直接拦截新页面与脚本请求，仅保留必要的既有会话清理路由。
- **回滚**：维护者可回滚到任一符合当前策略的保留已审版本。变更私有存储格式前，请评估旧版本对新格式文档的兼容性。

## 2. 保留自己的 HTTPS 站点 {#self-hosted}

如果你在自有域名上维护带有独立用户账号的外部网站（参考 [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web)）：

- **已准入的 Registry 来源**：在 Registry 注册正式生产 HTTPS origin、同源回调 URI、规范 App ID 与 client ID（与开发联调来源分开登记）。
- **受浏览器信任的 HTTPS**：始终提供有效 TLS 证书，切勿要求用户忽略证书警告。
- **窄边界服务端职责**：你的后端只负责站点自身登录态以及有限的 Nimi 登录与信令协调（`accountBinding`），不要在站点服务器上代理 AI 流量或保存 Runtime/模型服务商密钥。
- **浏览器直连 PC**：AI 提示词、生成结果与私有文件都在浏览器和用户主 PC Runtime 之间经 WebRTC 直接传输。

## 3. 发布 Android 签名包 {#android}

App Tools 不提供 APK 打包或应用商店上架流水线，Android 的构建、签名与商店分发全部由**应用自行负责**。

发布基于 `@nimiplatform/app-shell/mobile` 的 Android 12+ Capacitor 应用时，请遵循以下边界：

1. **仅使用 `android-app-link`**：生产与公开分发构建必须使用经系统校验的 HTTPS App Link，并在域名下发布包含**正式发布签名证书指纹**的 `/.well-known/assetlinks.json`。禁止在正式包中使用 `android-dev-scheme`（会被官方 Realm 与公共 Registry 拒绝）。
2. **注册生产 Android 来源**：在 Registry 中准入正式发布包名、正式签名证书摘要、HTTPS 回调 URI 与 client ID。
3. **保持关闭桥接日志**：在 `capacitor.config.ts` 中固定 `loggingBehavior: 'none'`，防止 OAuth 回调参数写入 Android 系统日志。
4. **使用自有 Gradle 签名流水线**：可参考 [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md#release-apk-build) 中 `build:android:release` 的环境变量与 keystore 签名实践。
5. **真机端到端验收**：发版前务必在 Android 12+ 真机上完成官方 Realm App Link 登录回调、真实网络下的 WebRTC 直连、实际能力调用、前后台切换恢复以及在 PC Home 中暂停/撤销来源的完整验证。

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/hosted-web-release.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/hosted-web-release.mjs)
- [`apps/hosted-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/hosted-web/README.md)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
